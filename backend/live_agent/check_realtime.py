"""
Diagnose OpenAI Realtime access for the AI teacher.
Run (from backend/, agent venv active):  python -m live_agent.check_realtime
Prints OK / the exact OpenAI error for each realtime model.
"""
import asyncio
import os
import ssl
from pathlib import Path

import certifi
from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parent.parent / ".env")
for var in ("SSL_CERT_FILE", "SSL_CERT_DIR"):
    v = os.environ.get(var)
    if v:
        try:
            ssl.create_default_context(**({"cafile": v} if var == "SSL_CERT_FILE" else {"capath": v}))
        except Exception:
            os.environ.pop(var, None)
os.environ.setdefault("SSL_CERT_FILE", certifi.where())

from openai import AsyncOpenAI  # noqa: E402

MODELS = [os.getenv("OPENAI_REALTIME_MODEL", "gpt-realtime"), "gpt-realtime-mini"]


async def check(client: AsyncOpenAI, model: str) -> None:
    try:
        async with client.realtime.connect(model=model) as conn:
            await conn.session.update(session={"type": "realtime", "output_modalities": ["text"]})
            await conn.conversation.item.create(
                item={"type": "message", "role": "user", "content": [{"type": "input_text", "text": "Say hi in 2 words."}]}
            )
            await conn.response.create()
            async for ev in conn:
                if ev.type == "error":
                    print(f"[{model}] ERROR: {ev.error.code} - {ev.error.message}")
                    return
                if ev.type == "response.done":
                    r = ev.response
                    detail = getattr(r, "status_details", None)
                    print(f"[{model}] {'OK' if r.status == 'completed' else 'FAILED'}: status={r.status} {detail or ''}")
                    return
    except Exception as exc:
        print(f"[{model}] EXCEPTION: {type(exc).__name__}: {exc}")


async def main() -> None:
    key = os.getenv("OPENAI_API_KEY", "")
    print(f"OPENAI_API_KEY loaded: {'yes' if key else 'NO'} (starts {key[:7]}..., {len(key)} chars)")
    client = AsyncOpenAI()
    for m in MODELS:
        await asyncio.wait_for(check(client, m), timeout=40)


if __name__ == "__main__":
    asyncio.run(main())
