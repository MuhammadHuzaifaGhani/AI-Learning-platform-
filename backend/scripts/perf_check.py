r"""
End-to-end timing of the course endpoints through the real app (no server needed).

    .\venv\Scripts\python scripts\perf_check.py                        # local DB from .env
    .\venv\Scripts\python scripts\perf_check.py --url "<DATABASE_URL>"  # another DB (read-only use)
    .\venv\Scripts\python scripts\perf_check.py --email x --password y  # a real account

Logs in (demo student by default), then times GET /courses, /courses/cards and
GET /courses/{id}, counting SQL statements per request.
"""
import argparse, asyncio, os, sys, time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
ap = argparse.ArgumentParser()
ap.add_argument("--url"); ap.add_argument("--email", default="zayd@elarion.com"); ap.add_argument("--password", default="Student123!")
a = ap.parse_args()
if a.url:
    os.environ["DATABASE_URL"] = a.url

from sqlalchemy import event
import httpx

from app.main import app
from app.database import engine as _engine

STATS = {"sql": 0}


def _count(conn, cursor, statement, parameters, context, executemany):
    STATS["sql"] += 1


async def timed(client, method, path, label=None, **kw):
    STATS["sql"] = 0
    t0 = time.perf_counter()
    r = await client.request(method, path, **kw)
    dt = (time.perf_counter() - t0) * 1000
    print(f"  {dt:7.0f} ms  {STATS['sql']:3d} SQL  {label or path} -> {r.status_code}")
    return r


async def main():
    event.listen(_engine.sync_engine, "before_cursor_execute", _count)
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test/api/v1", timeout=120) as c:
            await timed(c, "GET", "http://test/health/ready", "warm-up (connection / DB wake-up)")
            r = await timed(c, "POST", "/auth/login", json={"email": a.email, "password": a.password})
            h = {}
            if r.status_code == 200:
                h = {"Authorization": f"Bearer {r.json()['access_token']}"}
            else:
                print(f"     login failed ({r.status_code}) - continuing with public endpoints; pass --email/--password of a real account")
            print("\n-- GET /courses --")
            for i in range(3):
                r = await timed(c, "GET", "/courses?page=1&page_size=20", f"/courses  (run {i+1})", headers=h)
            items = r.json().get("items", []) if r.status_code == 200 else []
            print(f"     {len(items)} courses, total={r.json().get('total') if items else 0}")
            print("\n-- GET /courses/cards --")
            for i in range(2):
                await timed(c, "GET", "/courses/cards?page=1&page_size=20", f"/courses/cards  (run {i+1})", headers=h)
            if items:
                cid = items[0]["id"]
                print("\n-- GET /courses/{id} --")
                for i in range(2):
                    await timed(c, "GET", f"/courses/{cid}", f"/courses/{{id}}  (run {i+1})", headers=h)


asyncio.run(main())
