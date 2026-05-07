from src.writer.runtime_env import create_runtime_env


def _build_env(agent_id: str, base_env: dict[str, str]) -> dict[str, str]:
    return create_runtime_env(
        base_env,
        agent_id=agent_id,
        mode="test",
        project_dir="/tmp/rss-project",
    )


def test_codex_runtime_env_only_forwards_openai_keys() -> None:
    env = _build_env(
        "codex",
        {
            "HOME": "/Users/tester",
            "PATH": "/usr/bin",
            "OPENAI_API_KEY": "openai-key",
            "OPENAI_BASE_URL": "https://api.openai.example",
            "ANTHROPIC_API_KEY": "should-not-pass",
            "GOOGLE_API_KEY": "should-not-pass",
        },
    )

    assert env["OPENAI_API_KEY"] == "openai-key"
    assert env["OPENAI_BASE_URL"] == "https://api.openai.example"
    assert "ANTHROPIC_API_KEY" not in env
    assert "GOOGLE_API_KEY" not in env


def test_gemini_runtime_env_prefers_google_family_keys() -> None:
    env = _build_env(
        "gemini",
        {
            "HOME": "/Users/tester",
            "PATH": "/usr/bin",
            "GOOGLE_API_KEY": "google-key",
            "GEMINI_API_KEY": "gemini-key",
            "GEMINI_BASE_URL": "https://gemini.example",
            "OPENAI_API_KEY": "should-not-pass",
        },
    )

    assert env["GOOGLE_API_KEY"] == "google-key"
    assert env["GEMINI_API_KEY"] == "gemini-key"
    assert env["GEMINI_BASE_URL"] == "https://gemini.example"
    assert "OPENAI_API_KEY" not in env


def test_claude_runtime_env_strips_api_key_without_custom_base_url() -> None:
    env = _build_env(
        "claude-code",
        {
            "HOME": "/Users/tester",
            "PATH": "/usr/bin",
            "ANTHROPIC_API_KEY": "should-not-pass",
        },
    )

    assert "ANTHROPIC_API_KEY" not in env


def test_claude_runtime_env_keeps_api_key_with_custom_base_url() -> None:
    env = _build_env(
        "claude-code",
        {
            "HOME": "/Users/tester",
            "PATH": "/usr/bin",
            "ANTHROPIC_API_KEY": "anthropic-key",
            "ANTHROPIC_BASE_URL": "https://anthropic-proxy.example",
        },
    )

    assert env["ANTHROPIC_API_KEY"] == "anthropic-key"
    assert env["ANTHROPIC_BASE_URL"] == "https://anthropic-proxy.example"
