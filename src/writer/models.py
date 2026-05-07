"""写作链路共享数据模型。

保留当前主链路仍在使用的上下文与结构化输出定义，供
`src/api/routes/writer.py` 与 `src/writer/stream_executor.py` 复用。
"""

from __future__ import annotations

from dataclasses import dataclass, field

from pydantic import BaseModel, Field


class TweetOut(BaseModel):
    """单条短推"""

    content: str = Field(description="推文正文，≤280字")
    angle: str = Field(description="切入角度标签，如：数据型、争议型、经验分享型")
    hook_type: str = Field(description="钩子类型：信息差/反问/数据冲击/经验/站队")


class TweetsGenerationOut(BaseModel):
    """短推批量生成结果"""

    tweets: list[TweetOut] = Field(default_factory=list)


class ThreadPostOut(BaseModel):
    """Thread 中的单条"""

    position: int = Field(description="序号，从1开始")
    content: str = Field(description="单条推文内容，≤280字")
    role: str = Field(default="body", description="角色：hook/body/cta")
    visual_type: str = Field(
        default="",
        description="该条适合的视觉类型：cover/chart/quote-card/screenshot/diagram/carousel/none",
    )
    image_prompt: str = Field(default="", description="如果需要配图，这里提供给设计或出图模型的提示词")
    image_caption: str = Field(default="", description="该条配图的图注或补充说明")
    transition_to_next: str = Field(default="", description="这条如何自然过渡到下一条")


class ThreadGenerationOut(BaseModel):
    """长推 Thread 生成结果"""

    title: str = Field(default="", description="Thread 主题概括")
    posts: list[ThreadPostOut] = Field(default_factory=list)


class ArticleBlockOut(BaseModel):
    """公众号文章中的富内容块"""

    type: str = Field(
        description="块类型：heading/paragraph/quote/list/image/callout/divider",
    )
    text: str = Field(default="", description="heading/paragraph/quote/callout 使用的正文文本")
    level: int = Field(default=2, description="heading 等级，通常为 2 或 3")
    items: list[str] = Field(default_factory=list, description="list 块的条目")
    title: str = Field(default="", description="callout 块标题")
    variant: str = Field(
        default="",
        description="callout/list/image 的变体，如 insight/warning/checklist/timeline",
    )
    image_prompt: str = Field(default="", description="image 块的配图提示词")
    caption: str = Field(default="", description="quote/image 块的图注或引用说明")
    alt: str = Field(default="", description="image 块的替代文本")


class ArticleGenerationOut(BaseModel):
    """公众号文章生成结果"""

    title: str = Field(default="", description="文章标题")
    digest: str = Field(default="", description="摘要（120字以内）")
    blocks: list[ArticleBlockOut] = Field(default_factory=list, description="结构化富内容文档")


@dataclass
class TopicContext:
    """从 Stage 2 选题卡片构建的上下文"""

    title: str = ""
    core_message: str = ""
    source_type: str = ""
    source_detail: str = ""
    content_skeleton_opening: str = ""
    content_skeleton_body: list[str] = field(default_factory=list)
    content_skeleton_climax: str = ""
    content_skeleton_closing: str = ""
    differentiator: str = ""
    engagement_hook: str = ""
    writing_style: str = ""
    target_audience: str = ""
    platform_reason: str = ""
    desired_reader_reaction: str = ""
    title_options: list[str] = field(default_factory=list)
    related_themes: list[str] = field(default_factory=list)
    related_articles: list[str] = field(default_factory=list)
    related_article_contents: list[str] = field(default_factory=list)
    related_viewpoints: list[str] = field(default_factory=list)
    source_evidence: list[str] = field(default_factory=list)
    related_quotes: list[str] = field(default_factory=list)

    def to_prompt_text(self) -> str:
        lines = [
            f"## 选题标题\n{self.title}",
            f"\n## 核心信息\n{self.core_message}",
            f"\n## 选题来源\n{self.source_type}：{self.source_detail}",
            f"\n## 差异化优势\n{self.differentiator}",
            f"\n## 互动钩子\n{self.engagement_hook}",
        ]
        if self.writing_style:
            lines.append(f"\n## 写作风格建议\n{self.writing_style}")
        if self.target_audience:
            lines.append(f"\n## 目标受众\n{self.target_audience}")
        if self.platform_reason:
            lines.append(f"\n## 平台建议原因\n{self.platform_reason}")
        if self.desired_reader_reaction:
            lines.append(f"\n## 期待读者反应\n{self.desired_reader_reaction}")
        if self.title_options:
            lines.append("\n## 可选标题方向")
            for option in self.title_options[:5]:
                lines.append(f"- {option}")
        if self.content_skeleton_opening:
            lines.append("\n## 内容骨架")
            lines.append(f"- 开头：{self.content_skeleton_opening}")
            for i, body in enumerate(self.content_skeleton_body[:5], 1):
                lines.append(f"- 段落{i}：{body}")
            if self.content_skeleton_climax:
                lines.append(f"- 高潮：{self.content_skeleton_climax}")
            if self.content_skeleton_closing:
                lines.append(f"- 结尾：{self.content_skeleton_closing}")
        if self.related_themes:
            lines.append("\n## 相关主题")
            for theme in self.related_themes[:6]:
                lines.append(f"- {theme}")
        if self.related_viewpoints:
            lines.append("\n## 关键观点")
            for viewpoint in self.related_viewpoints[:8]:
                lines.append(f"- {viewpoint}")
        if self.related_articles:
            lines.append("\n## 关联文章")
            for article in self.related_articles[:8]:
                lines.append(f"- {article}")
        if self.related_article_contents:
            lines.append("\n## 关联文章正文")
            for article_content in self.related_article_contents[:5]:
                lines.append(article_content)
        if self.source_evidence:
            lines.append("\n## 证据与信号")
            for evidence in self.source_evidence[:8]:
                lines.append(f"- {evidence}")
        if self.related_quotes:
            lines.append("\n## 可引用素材")
            for q in self.related_quotes[:8]:
                lines.append(f"- {q}")
        return "\n".join(lines)
