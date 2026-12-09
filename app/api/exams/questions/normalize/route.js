import { NextResponse } from 'next/server';
import { getIronSession } from 'iron-session';
import { cookies } from 'next/headers';
import { sessionOptions } from '@/app/lib/session';
import { distributeExamPoints, recalculateExamScores, invalidateExamCache } from '@/app/lib/exams';
import { validateUserSession } from '@/app/lib/auth';
import { logFromRequest } from '@/app/lib/logger';
import redis, { isRedisReady } from '@/app/lib/redis';

async function getSession() {
    const cookieStore = await cookies();
    return await getIronSession(cookieStore, sessionOptions);
}

export async function POST(request) {
    const session = await getSession();

    if (!session.user || !['admin', 'teacher'].includes(session.user.roleName) || !await validateUserSession(session)) {
        return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    }

    try {
        const { examId } = await request.json();

        if (!examId) {
            return NextResponse.json({ message: 'Exam ID is required' }, { status: 400 });
        }

        await distributeExamPoints(examId);

        // Invalidate Redis Cache IMMEDIATELY after update
        await invalidateExamCache(examId);

        await recalculateExamScores(examId);

        logFromRequest(request, session, 'QUESTION_NORMALIZE_POINTS', 'info', { examId });

        return NextResponse.json({ message: 'Points distributed and scores recalculated successfully.' });
    } catch (error) {
        console.error('Normalization API Error:', error);
        return NextResponse.json({ message: 'Failed to normalize points', error: error.message }, { status: 500 });
    }
}
