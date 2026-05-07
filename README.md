# AI Content Pipeline

一个面向内容研究与创作场景的本地化 AI 内容管线。

它将 RSS 采集、文章入库、字幕提取、选题分析和 AI 写作放到同一个项目里，适合用来搭建个人知识雷达、内容素材池和写作工作台。

## 核心能力

- RSS / Atom 订阅源采集与 OPML 导入
- SQLite 持久化、内容去重、任务调度
- YouTube 字幕提取与转写链路
- FastAPI 后端 API + React 前端管理台
- AI 选题分析与聚合分析
- 基于本地 CLI Agent 的流式写作能力，支持 `Codex`、`Claude Code`、`Gemini`

## 技术栈

- 后端：Python、Click、FastAPI、SQLAlchemy、SQLite、APScheduler
- 前端：React、TypeScript、Vite、Tailwind CSS
- AI：LangChain、本地 CLI Agent、结构化 Pydantic 输出
- 运行方式：本地单机优先，可扩展到服务器部署

## 适用场景

- 跟踪 AI、技术、产品类 RSS 信息源
- 快速沉淀文章正文、摘要、字幕和结构化分析结果
- 从素材池中挑选选题并继续生成短推、Thread、公众号文章
- 作为个人内容中台或小团队研究工作台使用

## 项目结构

```text
src/
├── api/            # FastAPI 路由与 Schema
├── collector/      # RSS 采集与导入
├── config/         # 配置加载
├── llm/            # 分析与生成相关 LLM 调用
├── scheduler/      # 定时任务调度
├── storage/        # SQLAlchemy 数据模型与 DAO
├── transcriber/    # 字幕提取 / 转写
├── writer/         # AI 写作链路（Prompt、Skill、CLI Agent）
└── cli.py          # Click 命令行入口

web/                # 前端管理台
writer-skills/      # 写作 Skill 与 craft 规则
data/               # 运行时数据（数据库、日志、转录文本）
config.yaml         # 主配置文件
.env                # 本地环境变量
```

## 环境要求

- Python 3.11+
- [uv](https://docs.astral.sh/uv/)
- Node.js 20+
- npm 10+

可选依赖：

- `ffmpeg`：音视频处理
- `yt-dlp`：YouTube 字幕与媒体处理
- `chromium`：部分抓取场景可能会依赖

## 快速开始

### 1. 克隆项目

```bash
git clone https://github.com/sandpl/ai-content-pipeline
cd ai-content-pipeline
```

### 2. 安装依赖

```bash
make install
```

等价命令：

```bash
uv sync --extra dev
cd web && npm install
```

### 3. 配置环境变量

```bash
cp .env.example .env
```

然后根据你启用的能力补充必要的 Key，例如：

- `DEEPSEEK_API_KEY`
- `OPENAI_API_KEY`
- `GROQ_API_KEY`

说明：

- `config.yaml` 用于项目主配置
- `.env` 用于本地敏感信息，不应提交到仓库

### 4. 初始化数据库

```bash
make init-db
```


### 5. 启动后端

```bash
make serve
```

启动后可访问：

- API: `http://127.0.0.1:8000`
- Docs: `http://127.0.0.1:8000/api/docs`

### 8. 启动前端

```bash
make web-dev
```

默认开发地址：

- Web: `http://127.0.0.1:5173`

前端开发环境会自动把 `/api` 代理到 `127.0.0.1:8000`。



## 部署方式

### 方式一：本地开发部署

适合个人使用或二次开发。

```bash
make install
cp .env.example .env
make init-db
make import-opml OPML=./ai-feeds.opml
make serve
make web-dev
```


## 配置说明

### `config.yaml`

主配置文件，包含：

- 账号信息
- 采集器配置
- 存储目录配置
- 字幕提取配置
- LLM 配置
- Writer Agent 配置

### `.env`

本地私密配置，通常放：

- 各类 API Key
- Webhook
- 其他不适合公开的令牌

### `data/`

运行时目录，通常包含：

- SQLite 数据库
- 日志文件
- 转录与中间结果

该目录不应提交到 Git。

## 前端页面

- `Dashboard`：概览统计、趋势、快捷操作
- `Sources`：RSS 源管理、启停、编辑、导入
- `Articles`：文章筛选、检索、分页浏览
- `Article Detail`：正文、摘要、字幕查看
- `Writer`：基于 CLI Agent 的 AI 写作与流式协作


## 开源协议

本项目采用 [GPL-3.0](https://www.gnu.org/licenses/gpl-3.0.html) 协议开源。

如果你分发修改版本，需遵守 GPL-3.0 的传染性条款，并保留原协议与版权声明。
