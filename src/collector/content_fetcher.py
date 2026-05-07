"""原文抓取：使用 trafilatura 补全 RSS Feed 中缺失的正文，fallback 到无头浏览器"""

from __future__ import annotations

import logging
import re

import trafilatura
from playwright.sync_api import sync_playwright

logger = logging.getLogger(__name__)


def fetch_full_text(url: str) -> str | None:
    """
    抓取文章正文。
    先尝试 trafilatura（静态页面），失败或内容太短时自动 fallback 到 Playwright 无头浏览器。
    """
    # 先尝试 trafilatura
    try:
        downloaded = trafilatura.fetch_url(url)
        if downloaded:
            text = trafilatura.extract(
                downloaded,
                output_format="markdown",
                include_comments=False,
                include_tables=True,
                include_images=True,
            )
            if text and len(text.strip()) > 100:
                return text
            logger.debug("trafilatura extracted too short, falling back to browser")
    except Exception as e:
        logger.warning(f"trafilatura fetch failed: {e}")

    # trafilatura 失败或内容太短，尝试无头浏览器
    return _fetch_with_browser(url)


def _fetch_with_browser(url: str, timeout: int = 30000) -> str | None:
    """
    使用 Playwright 无头浏览器抓取 JS 渲染的页面正文。
    策略：domcontentloaded → 修复懒加载图片 → trafilatura 提取 Markdown
         → 从 DOM 直接补充文章区域内所有图片（处理 srcset/picture 标签）
    """
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            page = browser.new_page()
            page.goto(url, timeout=timeout, wait_until="domcontentloaded")
            page.wait_for_timeout(2000)

            # 修复懒加载图片
            page.evaluate("""
                document.querySelectorAll('img').forEach(img => {
                    const lazy = img.getAttribute('data-src')
                        || img.getAttribute('data-lazy-src')
                        || img.getAttribute('data-original');
                    if (lazy && (!img.src || img.src === window.location.href)) {
                        img.src = lazy;
                    }
                });
            """)

            # 提取主要内容区域 HTML
            content_selectors = [
                "article",
                '[role="main"]',
                ".post-content",
                ".article-content",
                ".entry-content",
                ".content",
                "main",
                "#content",
                "#main",
            ]
            content_selector_used = None
            html = None
            for selector in content_selectors:
                try:
                    el = page.query_selector(selector)
                    if el:
                        html = el.inner_html()
                        content_selector_used = selector
                        break
                except Exception:
                    continue
            if not html:
                html = page.content()

            # 从 DOM 直接收集文章区域内的图片 URL（处理 srcset / picture 结构）
            img_srcs: list[str] = []
            try:
                scope = content_selector_used or "body"
                img_srcs = page.evaluate(f"""
                    (() => {{
                        const container = document.querySelector('{scope}') || document.body;
                        const imgs = container.querySelectorAll('img, source');
                        const urls = new Set();
                        imgs.forEach(el => {{
                            // 优先取 src，再从 srcset 取第一个 URL
                            const src = el.src || el.getAttribute('data-src') || '';
                            if (src && !src.startsWith('data:') && !src.includes('avatar') && !src.includes('logo')) {{
                                urls.add(src);
                            }}
                            const srcset = el.getAttribute('srcset') || '';
                            if (srcset) {{
                                const first = srcset.trim().split(/[,\\s]+/)[0];
                                if (first && first.startsWith('http')) urls.add(first);
                            }}
                        }});
                        return [...urls];
                    }})()
                """)
            except Exception:
                pass

            browser.close()

            # trafilatura 提取 Markdown
            text = trafilatura.extract(
                html,
                output_format="markdown",
                include_comments=False,
                include_tables=True,
                include_images=True,
            )

            if not text or len(text.strip()) < 100:
                return None

            text = _clean_text(text)

            # 将 DOM 里抓到但 trafilatura 没包含的图片追加到正文末尾
            if img_srcs:
                import re as _re
                already = set(_re.findall(r'https?://[^\s\)\"\']+', text))
                missing = [s for s in img_srcs if s not in already]
                if missing:
                    text += "\n\n" + "\n".join(f"![]({s})" for s in missing)

            return text
    except Exception as e:
        logger.warning(f"browser fetch failed: {e}")
        return None


def _clean_text(text: str) -> str:
    """清理提取的文本"""
    # 移除多余的空行
    text = re.sub(r"\n{3,}", "\n\n", text)
    # 移除行首行尾空白
    lines = [line.strip() for line in text.split("\n")]
    return "\n".join(lines)

