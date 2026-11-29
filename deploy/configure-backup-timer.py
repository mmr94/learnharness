#!/usr/bin/env python3
"""Render a reviewed LearnHarness timer; never install or activate it.

The schedule has no default. Production validation uses systemd-analyze on the
administrator's Linux host. Unit installation remains a separate explicit step.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
from collections.abc import Callable


class TimerConfigurationError(ValueError):
    """The timer cannot be prepared safely."""


def validate_calendar(value: str) -> str:
    """Validate one literal calendar expression without unit-file expansion."""
    validate_literal(value)
    try:
        result = subprocess.run(
            ["systemd-analyze", "calendar", "--", value],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=10,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise TimerConfigurationError("Calendar validation requires systemd-analyze on Linux.") from error
    if result.returncode != 0:
        raise TimerConfigurationError("systemd-analyze refused the calendar expression.")
    return value


def validate_literal(value: str) -> str:
    """Always run injection checks, including when tests inject a validator."""
    if (
        not isinstance(value, str)
        or not value
        or value != value.strip()
        or len(value) > 256
        or value.startswith("-")
        or "%" in value
        or any(ord(character) < 32 or ord(character) > 126 for character in value)
    ):
        raise TimerConfigurationError("Provide one literal, printable calendar expression.")
    return value


def timer_text(calendar: str, validator: Callable[[str], str] = validate_calendar) -> str:
    calendar = validate_literal(calendar)
    validator(calendar)
    return (
        "# Prepared only; review policy and install explicitly before enabling.\n"
        "[Unit]\n"
        "Description=Schedule the configured LearnHarness encrypted backup\n"
        "\n[Timer]\n"
        f"OnCalendar={calendar}\n"
        "Persistent=true\n"
        "Unit=learnharness-backup.service\n"
        "\n[Install]\n"
        "WantedBy=timers.target\n"
    )


def checked_output(output: Path) -> Path:
    target = output.absolute()
    resolved = target.resolve(strict=False)
    home = Path.home()
    installed_directories = [
        Path("/etc/systemd"), Path("/run/systemd"),
        Path("/usr/lib/systemd"), Path("/lib/systemd"),
        home / ".config/systemd", home / ".local/share/systemd",
    ]
    for name in ("XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_RUNTIME_DIR"):
        value = os.environ.get(name)
        if value and Path(value).is_absolute():
            installed_directories.append(Path(value) / "systemd")
    for directory in installed_directories:
        if resolved.is_relative_to(directory.resolve(strict=False)):
            raise TimerConfigurationError("Render into a staging directory; unit installation is separate.")
    if target.exists() or target.is_symlink():
        raise TimerConfigurationError("The output must be a new file; existing files are never overwritten.")
    if not target.parent.is_dir():
        raise TimerConfigurationError("The output directory must already exist.")
    return target


def prepare_timer(
    calendar: str,
    output: Path,
    *,
    dry_run: bool = False,
    validator: Callable[[str], str] = validate_calendar,
) -> dict[str, str | bool]:
    text = timer_text(calendar, validator)
    target = checked_output(output)
    if not dry_run:
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
        try:
            descriptor = os.open(target, flags, 0o644)
        except OSError as error:
            raise TimerConfigurationError("The new timer file could not be created exclusively.") from error
        try:
            with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as stream:
                os.fchmod(stream.fileno(), 0o644)
                stream.write(text)
                stream.flush()
                os.fsync(stream.fileno())
        except BaseException:
            target.unlink(missing_ok=True)
            raise
    return {"calendar": calendar, "unit": "learnharness-backup.service", "output": str(target), "dryRun": dry_run}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--on-calendar", required=True, help="Explicit systemd calendar expression approved for this deployment")
    parser.add_argument("--output", type=Path, required=True, help="New staging file; never an installed systemd unit path")
    parser.add_argument("--dry-run", action="store_true", help="Validate and print the plan without creating a file")
    arguments = parser.parse_args(argv)
    try:
        result = prepare_timer(arguments.on_calendar, arguments.output, dry_run=arguments.dry_run)
    except TimerConfigurationError as error:
        parser.exit(1, f"Timer preparation refused: {error}\n")
    print(json.dumps(result, ensure_ascii=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
