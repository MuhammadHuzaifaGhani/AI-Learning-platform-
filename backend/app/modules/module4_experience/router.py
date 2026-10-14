"""
ELARION AI Learning Platform — Backend
Module: app/modules/module4_experience/router.py

Purpose:
    FastAPI router for Module 4 — Student Learning Experience & Dashboard.
    Endpoints:
      - Student aggregated dashboard (with Redis cache)
      - Enrolled courses progress
      - Real-time Server-Sent Events (SSE) notification streaming
      - Lesson completion and progress tracking
      - Paginated notifications and read-state management
      - Instructor / Admin student dashboard inspection
"""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, status
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.modules.module4_experience.schemas import (
    ChatRequest,
    ChatResponse,
    CompleteLessonRequest,
    CompleteLessonResponse,
    CourseProgressSummary,
    EnrollCourseRequest,
    EnrollmentResponse,
    NotificationListResponse,
    NotificationResponse,
    StudentDashboardResponse,
)
from app.modules.module4_experience.services import (
    dashboard_service,
    enrollment_service,
    notification_service,
    progress_service,
    sse_service,
)
from app.shared.dependencies import get_current_user, get_optional_current_user, require_any_role
from app.shared.exceptions import AuthorizationError

router = APIRouter(tags=["Student Experience & Dashboard"])


# =============================================================================
# Dashboard & Courses
# =============================================================================

@router.get(
    "/students/me/dashboard",
    response_model=StudentDashboardResponse,
    summary="Get aggregated student dashboard (Redis-cached)",
    dependencies=[Depends(require_any_role("Student"))]
)
async def get_my_dashboard(
    current_user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Returns student's complete aggregated dashboard:
    enrolled courses, progress %, next recommended lesson,
    skill mastery radar, active remediations, and unread notifications.
    Sub-50ms response via Redis cache.
    """
    return await dashboard_service.get_aggregated_student_dashboard(
        db=db,
        student_id=current_user.id,
        use_cache=True,
    )


@router.get(
    "/students/me/courses",
    response_model=list[CourseProgressSummary],
    summary="Get enrolled courses with progress",
    dependencies=[Depends(require_any_role("Student"))]
)
async def get_my_courses(
    current_user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Returns list of courses the student is learning with completed and locked lesson counts.
    """
    dashboard = await dashboard_service.get_aggregated_student_dashboard(
        db=db,
        student_id=current_user.id,
        use_cache=True,
    )
    return dashboard.enrolled_courses


@router.get(
    "/students/me/events",
    summary="Real-time Server-Sent Events (SSE) stream",
    response_class=StreamingResponse,
)
async def stream_student_events(
    current_user=Depends(get_current_user),
):
    """
    Establishes a persistent Server-Sent Events (SSE) stream.
    Pushes real-time notifications (test graded, remediation ready, lesson unlocked)
    from Redis Pub/Sub directly to the client without polling.
    """
    return StreamingResponse(
        sse_service.student_event_generator(current_user.id),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.get(
    "/students/{student_id}/dashboard",
    response_model=StudentDashboardResponse,
    summary="View specific student dashboard (Instructor / Admin only)",
)
async def get_student_dashboard_for_staff(
    student_id: uuid.UUID,
    current_user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Allows assigned Instructors and Admins to inspect student learning progress,
    skill mastery radar, and active remediation plans.
    """
    if not (current_user.has_role("Instructor") or current_user.has_role("Admin")):
        raise AuthorizationError("Only Instructors and Admins can inspect other students' dashboards.")

    return await dashboard_service.get_aggregated_student_dashboard(
        db=db,
        student_id=student_id,
        use_cache=False,
        instructor_id=None if current_user.has_role("Admin") else current_user.id,
    )


# =============================================================================
# Lesson Progress
# =============================================================================

@router.post(
    "/lessons/{lesson_id}/complete",
    response_model=CompleteLessonResponse,
    status_code=status.HTTP_200_OK,
    summary="Mark a lesson as completed",
)
async def complete_lesson(
    lesson_id: uuid.UUID,
    body: CompleteLessonRequest,
    current_user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Marks a lesson as completed for the student.
    Idempotent: safe to call multiple times.
    Updates LearningPathState to 'mastered' and automatically invalidates Redis dashboard cache.
    """
    if not current_user.has_role("Student"):
        raise AuthorizationError("Only students can track progress.")

    from app.modules.module5_assessment.services.access_service import require_target_access
    await require_target_access(db, current_user, lesson_id=lesson_id, student_mode=True)

    progress = await progress_service.mark_lesson_complete(
        db=db,
        student_id=current_user.id,
        lesson_id=lesson_id,
        time_spent_seconds=body.time_spent_seconds,
    )
    return CompleteLessonResponse(
        message="Lesson marked as completed.",
        lesson_id=lesson_id,
        completed_at=progress.completed_at,
    )


@router.get(
    "/students/me/progress/lessons",
    response_model=list[uuid.UUID],
    summary="Get list of completed lesson IDs",
)
async def get_completed_lessons(
    current_user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    if not current_user.has_role("Student"):
        raise AuthorizationError("Only students can track progress.")
    from sqlalchemy import select
    from app.modules.module4_experience.models import StudentProgress
    result = await db.execute(
        select(StudentProgress.lesson_id).where(
            StudentProgress.student_id == current_user.id,
            StudentProgress.completed == True
        )
    )
    return [row[0] for row in result.all()]


@router.get(
    "/students/me/activity",
    summary="Get real student recent learning activity",
)
async def get_recent_activity(
    current_user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    if not current_user.has_role("Student"):
        return []
    from sqlalchemy import select
    from app.modules.module4_experience.models import StudentProgress
    from app.modules.module2_content.models import Lesson, CourseModule, Course
    result = await db.execute(
        select(
            StudentProgress.lesson_id,
            Lesson.title.label("lesson_title"),
            Course.title.label("course_title"),
            Course.slug.label("course_slug"),
            StudentProgress.completed_at,
        )
        .join(Lesson, Lesson.id == StudentProgress.lesson_id)
        .join(CourseModule, CourseModule.id == Lesson.module_id)
        .join(Course, Course.id == CourseModule.course_id)
        .where(
            StudentProgress.student_id == current_user.id,
            StudentProgress.completed == True,
        )
        .order_by(StudentProgress.completed_at.desc())
        .limit(10)
    )
    rows = result.all()
    activity = []
    for r in rows:
        activity.append({
            "id": str(r.lesson_id),
            "lesson_title": r.lesson_title,
            "course_title": r.course_title,
            "course_slug": r.course_slug,
            "completed_at": r.completed_at.isoformat() if r.completed_at else None,
            "xp": 50,
        })
    return activity


@router.get(
    "/courses/{course_id}/progress",
    summary="Get course completion statistics",
)
async def get_course_progress(
    course_id: uuid.UUID,
    current_user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Return completion statistics (total, completed, locked, percentage) for a course."""
    if not current_user.has_role("Student"):
        raise AuthorizationError("Only students can track progress.")
    return await progress_service.get_course_progress(
        db=db,
        student_id=current_user.id,
        course_id=course_id,
    )


# =============================================================================
# Notifications
# =============================================================================

@router.get(
    "/notifications",
    response_model=NotificationListResponse,
    summary="Get paginated student notifications",
)
async def list_notifications(
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
    unread_only: Annotated[bool, Query()] = False,
    current_user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Lists student in-app notifications with read status and unread count.
    """
    items, total, unread_count = await notification_service.get_student_notifications(
        db=db,
        student_id=current_user.id,
        page=page,
        page_size=page_size,
        unread_only=unread_only,
    )
    return NotificationListResponse(
        items=[
            NotificationResponse(
                id=n.id,
                student_id=n.student_id,
                notification_type=n.notification_type.value,
                title=n.title,
                body=n.body,
                payload=n.payload,
                read=n.read,
                read_at=n.read_at,
                created_at=n.created_at,
            )
            for n in items
        ],
        total=total,
        unread_count=unread_count,
        page=page,
        page_size=page_size,
    )


@router.patch(
    "/notifications/{notification_id}/read",
    response_model=NotificationResponse,
    summary="Mark notification as read",
)
async def mark_read(
    notification_id: uuid.UUID,
    current_user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Marks a single notification as read.
    """
    notif = await notification_service.mark_notification_as_read(
        db=db,
        student_id=current_user.id,
        notification_id=notification_id,
    )
    return NotificationResponse(
        id=notif.id,
        student_id=notif.student_id,
        notification_type=notif.notification_type.value,
        title=notif.title,
        body=notif.body,
        payload=notif.payload,
        read=notif.read,
        read_at=notif.read_at,
        created_at=notif.created_at,
    )


@router.post(
    "/notifications/read-all",
    summary="Mark all notifications as read",
)
async def mark_all_read(
    current_user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Bulk marks all unread notifications as read for current student.
    """
    count = await notification_service.mark_all_notifications_as_read(
        db=db,
        student_id=current_user.id,
    )
    return {
        "message": "All notifications marked as read.",
        "updated_count": count,
    }


# =============================================================================
# Student Course Enrollment Endpoints
# =============================================================================

@router.post(
    "/enrollments",
    response_model=EnrollmentResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Enroll student in a course",
    tags=["Enrollments"],
)
async def enroll_course(
    body: EnrollCourseRequest,
    current_user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Enrolls the logged-in student in a published course.
    Idempotent: returns existing enrollment if already enrolled.
    """
    return await enrollment_service.enroll_student(
        db=db,
        student_id=current_user.id,
        course_id=body.course_id,
    )


@router.get(
    "/enrollments/me",
    response_model=list[EnrollmentResponse],
    summary="List student's active enrollments",
    tags=["Enrollments"],
)
async def get_my_enrollments(
    current_user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Returns all active course enrollments for the current student."""
    enrollments = await enrollment_service.get_student_enrollments(
        db=db,
        student_id=current_user.id,
    )
    return [
        EnrollmentResponse(
            id=e.id,
            student_id=e.student_id,
            course_id=e.course_id,
            status=e.status,
            enrolled_at=e.enrolled_at,
            course_title=e.course.title if e.course else None,
            course_slug=e.course.slug if e.course else None,
        )
        for e in enrollments
    ]


@router.delete(
    "/enrollments/{course_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Unenroll from a course",
    tags=["Enrollments"],
)
async def unenroll_course(
    course_id: uuid.UUID,
    current_user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Un-enrolls current student from course."""
    await enrollment_service.unenroll_student(
        db=db,
        student_id=current_user.id,
        course_id=course_id,
    )


# =============================================================================
# Elo AI Learning Buddy Chatbot (LLM-powered)
# =============================================================================

@router.post(
    "/students/chat",
    response_model=ChatResponse,
    summary="Real LLM chat with Elo, the student's AI learning buddy",
    tags=["AI Assistant"],
)
async def chat_with_elo(
    payload: ChatRequest,
    current_user=Depends(get_optional_current_user),
):
    """
    Real AI chat endpoint powered by OpenAI / Groq / Anthropic LLM.
    Adapts answers dynamically to the student's grade level (1-5),
    providing warm, encouraging, engaging explanations just like ChatGPT/Claude.
    """
    from app.shared.ai_client import generate_llm_completion

    student_name = payload.student_name
    if not student_name and current_user:
        student_name = getattr(current_user, "name", None) or getattr(current_user, "full_name", None)
    if not student_name:
        student_name = "Learner"

    grade = payload.grade or 5

    system_prompt = (
        f"You are Elo, a warm, super encouraging, friendly AI study buddy and learning tutor for an elementary/middle school student. "
        f"The student's name is '{student_name}', and they are in Grade {grade}. "
        f"CRITICAL INSTRUCTIONS:\n"
        f"1. Always tailor your vocabulary, examples, and tone specifically for a Grade {grade} student.\n"
        f"2. Be concise (2-4 short sentences or bullet points unless they ask for a story or deep explanation).\n"
        f"3. Use cheerful emojis, clear real-world analogies (like toys, animals, food, or video games), and an enthusiastic tone.\n"
        f"4. If they ask about concepts (e.g. AI, machine learning, science, fractions, planets), answer clearly and directly with a fun example.\n"
        f"5. End with a light, engaging question or prompt to keep them curious.\n"
        f"6. Never say you are an AI developed by OpenAI; you are Elo, their learning buddy!"
    )

    # Build prompt with recent conversation history if provided
    prompt_lines = []
    if payload.history:
        for item in payload.history[-6:]:
            role_label = student_name if item.role == "user" else "Elo"
            prompt_lines.append(f"{role_label}: {item.content}")
    prompt_lines.append(f"{student_name}: {payload.message}")
    prompt_lines.append("Elo:")
    user_prompt = "\n".join(prompt_lines)

    try:
        reply_text = await generate_llm_completion(
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            temperature=0.7,
            max_tokens=500,
            json_mode=False,
            max_retries=2,
        )
        reply = reply_text.strip()
    except Exception as e:
        reply = (
            f"Hey {student_name}! 🌟 I'm thinking super hard about that right now! "
            f"Could you ask me that again or tell me one more clue about what you want to explore?"
        )

    return ChatResponse(reply=reply)

