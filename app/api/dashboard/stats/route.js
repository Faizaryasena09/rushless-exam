import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { query } from '@/app/lib/db';
import { validateUserSessionFast } from '@/app/lib/auth';
import { getExamsList } from '@/app/lib/exams';
import redis, { isRedisReady } from '@/app/lib/redis';

export const dynamic = 'force-dynamic';

const STATS_TTL_SECONDS = 7;
const STATS_TTL_MS = STATS_TTL_SECONDS * 1000;

function memoryCache() {
    if (!globalThis.__rushlessDashboardStatsCache) {
        globalThis.__rushlessDashboardStatsCache = new Map();
    }
    return globalThis.__rushlessDashboardStatsCache;
}

export async function GET() {
    const cookieStore = await cookies();
    const session = await getIronSession(cookieStore, sessionOptions);

    if (!session.user || !await validateUserSessionFast(session)) {
        return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    }

    const role = session.user.roleName;
    if (role !== 'admin' && role !== 'teacher') {
        return NextResponse.json({ role }, { status: 200 });
    }

    const cacheKey = role === 'admin'
        ? 'dashboard:stats:admin'
        : `dashboard:stats:teacher:${session.user.id}`;

    const memory = memoryCache().get(cacheKey);
    if (memory && Date.now() < memory.expiresAt) return NextResponse.json(memory.value);

    if (isRedisReady()) {
        const cached = await redis.get(cacheKey).catch(() => null);
        if (cached) {
            try {
                const value = JSON.parse(cached);
                memoryCache().set(cacheKey, { value, expiresAt: Date.now() + STATS_TTL_MS });
                return NextResponse.json(value);
            } catch {
                // cache rusak, lanjut DB
            }
        }
    }

    try {
        const respond = (value) => {
            memoryCache().set(cacheKey, { value, expiresAt: Date.now() + STATS_TTL_MS });
            if (isRedisReady()) {
                redis.set(cacheKey, JSON.stringify(value), 'EX', STATS_TTL_SECONDS).catch(() => {});
            }
            return NextResponse.json(value);
        };

        if (role === 'admin') {
            const [examCount] = await query({ query: 'SELECT COUNT(*) AS count FROM rhs_exams' });
            const [userCount] = await query({ query: 'SELECT COUNT(*) AS count FROM rhs_users' });
            const [questionCount] = await query({ query: 'SELECT COUNT(*) AS count FROM rhs_exam_questions' });

            return respond({
                totalExams: Number(examCount?.count || 0),
                totalUsers: Number(userCount?.count || 0),
                totalQuestions: Number(questionCount?.count || 0),
            });
        }

        // Teacher: hanya hitung ujian & soal yang menjadi hak akses guru tersebut
        const exams = await getExamsList(session.user);
        const examIds = exams.map(e => Number(e.id)).filter(Boolean);

        let totalQuestions = 0;
        if (examIds.length > 0) {
            const placeholders = examIds.map(() => '?').join(',');
            const [qCount] = await query({
                query: `SELECT COUNT(*) AS count FROM rhs_exam_questions WHERE exam_id IN (${placeholders})`,
                values: examIds
            });
            totalQuestions = Number(qCount?.count || 0);
        }

        return respond({
            totalExams: exams.length,
            totalQuestions,
        });
    } catch (error) {
        console.error('Dashboard stats error:', error);
        return NextResponse.json({ message: 'Failed to load dashboard stats' }, { status: 500 });
    }
}
