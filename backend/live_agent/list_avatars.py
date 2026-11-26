"""
List the HeyGen LiveAvatar avatars you can use for the teacher.
Run (from backend/, agent venv active):  python -m live_agent.list_avatars
Prints name, avatar id and a preview link. Open the preview links in the browser,
pick the teacher, then put her id in backend/.env as LIVEAVATAR_AVATAR_ID.
"""
import json
import os
import ssl
import urllib.error
import urllib.request
from pathlib import Path

import certifi
from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parent.parent / ".env")
API = "https://api.liveavatar.com/v1/avatars"


def fetch(kind: str, key: str) -> list[dict]:
    ctx = ssl.create_default_context(cafile=certifi.where())
    out: list[dict] = []
    page = 1
    while page <= 10:
        url = f"{API}{'/' + kind if kind else ''}?page={page}&page_size=100"
        req = urllib.request.Request(url, headers={"X-API-KEY": key})
        with urllib.request.urlopen(req, timeout=30, context=ctx) as r:
            data = json.load(r).get("data") or {}
        out += data.get("results") or []
        if not data.get("next"):
            break
        page += 1
    return out


def main() -> None:
    key = os.getenv("LIVEAVATAR_API_KEY", "").strip()
    if not key:
        print("LIVEAVATAR_API_KEY is missing in backend/.env")
        return
    for kind, title in (("public", "PUBLIC AVATARS (ready to use)"), ("", "YOUR OWN AVATARS")):
        try:
            rows = fetch(kind, key)
        except urllib.error.HTTPError as e:
            print(f"\n{title}: HTTP {e.code} {e.read()[:200].decode('utf-8', 'ignore')}")
            continue
        except Exception as e:
            print(f"\n{title}: {type(e).__name__}: {e}")
            continue
        rows = [r for r in rows if (r.get("status") or "ACTIVE") == "ACTIVE" and not r.get("is_expired")]
        print(f"\n{title}: {len(rows)}")
        for r in sorted(rows, key=lambda r: (r.get("name") or "").lower()):
            print(f"  {(r.get('name') or '?')[:34]:<34}  {r.get('id')}  {'1080p' if r.get('is_1080p') else '     '}  {r.get('preview_url') or ''}")


if __name__ == "__main__":
    main()
