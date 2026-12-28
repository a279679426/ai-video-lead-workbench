#!/usr/bin/env python3
"""Resolve one public Douyin video through Douyin_TikTok_Download_API v5.

This bridge intentionally avoids the project's database and Docker services. It
mints one short-lived guest identity, fetches video detail, and emits only the
metadata needed by the local Node application. Cookies and signed API URLs are
never printed.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import shutil
import sys
import tempfile
import uuid
from pathlib import Path


RESULT_MARKER = "__DTK_RESULT__"


def configure_imports(repo: Path) -> None:
    sys.path.insert(0, str(repo / "docker"))


async def resolve_video(share_text: str, repo: Path) -> dict[str, object]:
    configure_imports(repo)

    from browser_rpc.backends.base import MintPlan
    from browser_rpc.backends.cloak import CloakBackend
    from browser_rpc.geo import GeoProfile
    from browser_rpc.settings import Settings
    from browser_rpc.validation import LANDING_URLS
    from browser_rpc.validation import Platform as BrowserPlatform
    from dtk.core.config import Config
    from dtk.core.types import BrowserFamily, Outcome, Platform
    from dtk.identity.pool import LiveIdentity
    from dtk.ops.pipeline import call_endpoint, resolve_target, signing_stack
    from dtk.transport.base import Fingerprint
    from dtk.worker import registry

    target = await resolve_target(share_text, timeout=40.0)
    if target.platform is not Platform.DOUYIN:
        raise ValueError("该链接不是抖音视频")

    profile_dir = tempfile.mkdtemp(prefix="dtk-douyin-profile-")
    backend = CloakBackend(Settings(headless=True, prewarm=False))
    try:
        await backend.start()
        minted = await backend.mint(
            MintPlan(
                platform=BrowserPlatform.DOUYIN,
                landing_url=LANDING_URLS[BrowserPlatform.DOUYIN],
                profile_dir=profile_dir,
                geo=GeoProfile(
                    timezone="Asia/Shanghai",
                    locale="zh-CN",
                    languages="zh-CN,zh;q=0.9",
                    country="CN",
                ),
                timeout_seconds=75.0,
            )
        )
    finally:
        await backend.close()
        shutil.rmtree(profile_dir, ignore_errors=True)

    identity = LiveIdentity(
        id=str(uuid.uuid4()),
        platform=Platform.DOUYIN,
        cookies=dict(minted.cookies),
        fingerprint=Fingerprint(
            browser_family=BrowserFamily(minted.browser_family),
            browser_major=minted.browser_major,
            user_agent=minted.user_agent,
            platform=minted.navigator_platform,
            screen=minted.screen,
            language=minted.language,
            timezone=minted.timezone,
            hardware_concurrency=minted.hardware_concurrency,
            device_memory=minted.device_memory,
        ),
        proxy_url=None,
        authenticated=False,
    )

    call = registry.resolve(target.endpoint, target.params, Config.defaults())
    async with signing_stack("") as (transport, signers):
        response = await call_endpoint(transport, signers, identity, call, timeout=60.0)
        classification = transport.classify(response)
        if classification.outcome is not Outcome.OK:
            raise RuntimeError(
                f"抖音返回 {response.status}，分类为 {classification.outcome.value}"
            )
        payload = response.json_or_none()
        if not isinstance(payload, dict):
            raise RuntimeError("抖音返回了无法解析的数据")
        content = call.parse(payload)

    if content.is_private:
        raise ValueError("这条视频已设为私密")
    if content.is_deleted:
        raise ValueError("这条视频已删除")

    urls: list[str] = []
    if content.media.video is not None:
        urls.extend([content.media.video.url, *content.media.video.urls])
    for stream in content.media.streams:
        urls.extend([stream.url, *stream.urls])
    play_urls = list(dict.fromkeys(url for url in urls if url.startswith(("http://", "https://"))))
    if not play_urls:
        raise ValueError("这条视频没有可用的公开播放地址")

    return {
        "videoId": content.content_id,
        "title": content.title or content.description,
        "author": content.author.nickname,
        "durationMs": content.duration_ms,
        "canonicalUrl": content.web_url,
        "playUrls": play_urls,
        "userAgent": minted.user_agent,
        "method": "Douyin_TikTok_Download_API v5 + 本机离线语音识别",
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("share_text")
    parser.add_argument("--repo", required=True)
    args = parser.parse_args()
    result = asyncio.run(resolve_video(args.share_text, Path(args.repo).resolve()))
    print(f"{RESULT_MARKER}{json.dumps(result, ensure_ascii=False, separators=(',', ':'))}")


if __name__ == "__main__":
    main()
