import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { query } from '@/app/lib/db';
import { validateUserSession } from '@/app/lib/auth';
import { getExamsList } from '@/app/lib/exams';

export const dynamic = 'force-dynamic';

export async function GET() {
    const cookieStore = await cookies();
    const session = await getIronSession(cookieStore, sessionOptions);

    if (!session.user || !await validateUserSession(session)) {
        return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    }

    const role = session.user.roleName;
    if (role !== 'admin' && role !== 'teacher') {
        return NextResponse.json({ role }, { status: 200 });
    }

    try {
        if (role === 'admin') {
            const [examCount] = await query({ query: 'SELECT COUNT(*) AS count FROM rhs_exams' });
            const [userCount] = await query({ query: 'SELECT COUNT(*) AS count FROM rhs_users' });
            const [questionCount] = await query({ query: 'SELECT COUNT(*) AS count FROM rhs_exam_questions' });

            return NextResponse.json({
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

        return NextResponse.json({
            totalExams: exams.length,
            totalQuestions,
        });
    } catch (error) {
        console.error('Dashboard stats error:', error);
        return NextResponse.json({ message: 'Failed to load dashboard stats' }, { status: 500 });
    }
}
