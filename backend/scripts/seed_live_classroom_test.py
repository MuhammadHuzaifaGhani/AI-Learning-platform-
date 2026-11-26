"""
Dev helper: create a LIVE test class that a given student can join right now.

Usage (backend venv active, local DB running):
    python -m scripts.seed_live_classroom_test you@example.com

What it does:
  1. Finds the student by email.
  2. Picks a course (prefers the student's grade), publishes it if needed.
  3. Enrolls the student in that course (active).
  4. Creates a live session that started 1 minute ago, status=live,
     with a LiveKit room (VIDEO_PROVIDER=livekit).
"""
import asyncio
import os
import sys
import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import text

from app.database import get_db_session
from app.modules.module3_live.services.video_provider import get_video_provider


async def main(email: str) -> None:
    email = email.lower().strip()
    async with get_db_session() as db:
        student = (await db.execute(text("SELECT id, first_name FROM users WHERE email = :e"), {"e": email})).first()
        if not student:
            print(f"No user with email {email} in this database.")
            recent = (await db.execute(text("SELECT email, created_at FROM users ORDER BY created_at DESC LIMIT 5"))).all()
            print(f"Database: {db.bind.url.render_as_string(hide_password=True)}")
            print("Most recent accounts here:" if recent else "This database has no accounts at all.")
            for r in recent:
                print(f"  - {r[0]}  ({r[1]:%Y-%m-%d %H:%M})")
            return
        sid = student[0]

        grade_row = (await db.execute(text("SELECT grade FROM student_profiles WHERE user_id = :u"), {"u": sid})).first() \
            if (await db.execute(text("SELECT to_regclass('public.student_profiles')"))).scalar() else None
        grade = grade_row[0] if grade_row else None

        course = (await db.execute(text("""
            SELECT id, title, instructor_id, status FROM courses
            WHERE instructor_id IS NOT NULL
            ORDER BY (grade = :g) DESC NULLS LAST, (status = 'published') DESC, created_at
            LIMIT 1
        """), {"g": grade})).first()
        if not course:
            print("No courses in the local database. Run:  python -m scripts.seed_courses   then try again.")
            return
        cid, ctitle, instructor_id, cstatus = course
        if str(cstatus) != "published":
            await db.execute(text("UPDATE courses SET status = 'published' WHERE id = :c"), {"c": cid})

        enrolled = (await db.execute(text(
            "SELECT id FROM enrollments WHERE student_id = :s AND course_id = :c"), {"s": sid, "c": cid})).first()
        if enrolled:
            await db.execute(text("UPDATE enrollments SET status = 'active' WHERE id = :i"), {"i": enrolled[0]})
        else:
            await db.execute(text("""
                INSERT INTO enrollments (id, student_id, course_id, status, enrolled_at, updated_at)
                VALUES (:i, :s, :c, 'active', NOW(), NOW())
            """), {"i": uuid.uuid4(), "s": sid, "c": cid})

        provider = get_video_provider()
        session_id = uuid.uuid4()
        title = f"Live test class — {ctitle}"
        room_id, room_url = await provider.create_room(session_id, title, 100)
        now = datetime.now(timezone.utc)
        await db.execute(text("""
            INSERT INTO live_sessions (id, course_id, instructor_id, title, description, scheduled_at,
                duration_minutes, max_participants, status, video_provider, room_id, room_url, created_at, updated_at)
            VALUES (:id, :c, :ins, :t, 'Test session for the live AI classroom', :at,
                45, 100, 'live', :prov, :room, :url, NOW(), NOW())
        """), {"id": session_id, "c": cid, "ins": instructor_id, "t": title, "at": now - timedelta(minutes=1),
               "prov": provider.name, "room": room_id, "url": room_url})
        await db.commit()

    print("Done!")
    print(f"  Student : {email}")
    print(f"  Course  : {ctitle}")
    print(f"  Class   : {title}  (provider={provider.name}, room={room_id})")
    site = (os.getenv("CLASS_SITE_URL") or "http://localhost:3000").rstrip("/")
    print(f"  Open    : {site}/dashboard/live/{session_id}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print("Usage: python -m scripts.seed_live_classroom_test <student-email>")
        sys.exit(1)
    asyncio.run(main(sys.argv[1]))
