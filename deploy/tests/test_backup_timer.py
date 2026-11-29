"""No systemd services are started or installed by these tests."""
import importlib.util
from pathlib import Path
import stat
import subprocess
import tempfile
import unittest
from unittest.mock import patch


MODULE = Path(__file__).parents[1] / "configure-backup-timer.py"
SPEC = importlib.util.spec_from_file_location("backup_timer", MODULE)
timer = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(timer)


class BackupTimerTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.output = Path(self.temporary.name) / "learnharness-backup.timer"

    def test_explicit_schedule_renders_without_installing(self):
        seen = []
        plan = timer.prepare_timer("*-*-* 03:30:00 UTC", self.output, validator=lambda value: seen.append(value))
        text = self.output.read_text()
        self.assertEqual(seen, ["*-*-* 03:30:00 UTC"])
        self.assertIn("OnCalendar=*-*-* 03:30:00 UTC\n", text)
        self.assertIn("Persistent=true\n", text)
        self.assertIn("Unit=learnharness-backup.service\n", text)
        self.assertFalse(plan["dryRun"])
        self.assertEqual(stat.S_IMODE(self.output.stat().st_mode), 0o644)

    def test_dry_run_writes_nothing_and_does_not_activate(self):
        with patch.object(timer.subprocess, "run", side_effect=AssertionError("No command expected with injected validator")):
            plan = timer.prepare_timer("daily", self.output, dry_run=True, validator=lambda value: value)
        self.assertTrue(plan["dryRun"])
        self.assertFalse(self.output.exists())

    def test_no_overwrite_existing_file_or_symlink(self):
        self.output.write_text("keep me")
        for dry_run in (False, True):
            with self.assertRaises(timer.TimerConfigurationError):
                timer.prepare_timer("daily", self.output, dry_run=dry_run, validator=lambda value: value)
        self.assertEqual(self.output.read_text(), "keep me")
        self.output.unlink()
        self.output.symlink_to(Path(self.temporary.name) / "absent")
        with self.assertRaises(timer.TimerConfigurationError):
            timer.prepare_timer("daily", self.output, validator=lambda value: value)

    def test_unit_injection_and_expansion_are_rejected_before_validator(self):
        for value in ("", " daily", "daily ", "daily\nUnit=evil.service", "daily\rOnBootSec=1", "daily\x00", "daily\t", "%H", "--help", "éveryday", "x" * 257):
            with self.subTest(value=repr(value)):
                with self.assertRaises(timer.TimerConfigurationError):
                    timer.prepare_timer(value, self.output, validator=lambda _: self.fail("Unsafe value reached validator"))
        self.assertFalse(self.output.exists())

    def test_invalid_calendar_is_rejected_by_systemd_without_shell(self):
        with patch.object(timer.subprocess, "run", return_value=subprocess.CompletedProcess([], 1)) as run:
            with self.assertRaises(timer.TimerConfigurationError):
                timer.prepare_timer("not a date", self.output)
        self.assertEqual(run.call_args.args[0], ["systemd-analyze", "calendar", "--", "not a date"])
        self.assertNotIn("shell", run.call_args.kwargs)
        self.assertFalse(self.output.exists())

    def test_missing_or_hung_validator_refuses_generation(self):
        for error in (FileNotFoundError(), subprocess.TimeoutExpired("systemd-analyze", 10)):
            with patch.object(timer.subprocess, "run", side_effect=error):
                with self.assertRaises(timer.TimerConfigurationError):
                    timer.prepare_timer("daily", self.output)
        self.assertFalse(self.output.exists())

    def test_installed_unit_directories_are_forbidden(self):
        for directory in ("/etc/systemd/system", "/run/systemd/system", "/usr/lib/systemd/system", "/lib/systemd/system"):
            with self.subTest(directory=directory):
                with self.assertRaises(timer.TimerConfigurationError):
                    timer.prepare_timer("daily", Path(directory) / "learnharness-backup.timer", validator=lambda value: value)

    def test_home_user_unit_directories_are_forbidden(self):
        home = Path(self.temporary.name) / "home"
        with patch.object(timer.Path, "home", return_value=home):
            for directory in (home / ".config/systemd/user", home / ".local/share/systemd/user"):
                with self.subTest(directory=str(directory)):
                    with self.assertRaisesRegex(timer.TimerConfigurationError, "staging directory"):
                        timer.prepare_timer("daily", directory / "learnharness-backup.timer", validator=lambda value: value)

    def test_explicit_xdg_user_unit_directories_are_forbidden(self):
        for name in ("XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_RUNTIME_DIR"):
            directory = Path(self.temporary.name) / name
            with self.subTest(variable=name), patch.dict(timer.os.environ, {name: str(directory)}):
                with self.assertRaisesRegex(timer.TimerConfigurationError, "staging directory"):
                    timer.prepare_timer("daily", directory / "systemd/user/learnharness-backup.timer", validator=lambda value: value)

    def test_symlink_alias_of_user_unit_directory_is_forbidden(self):
        home = Path(self.temporary.name) / "home"
        actual = Path(self.temporary.name) / "actual-config"
        home.mkdir()
        actual.mkdir()
        (home / ".config").symlink_to(actual, target_is_directory=True)
        with patch.object(timer.Path, "home", return_value=home):
            with self.assertRaisesRegex(timer.TimerConfigurationError, "staging directory"):
                timer.prepare_timer("daily", actual / "systemd/user/learnharness-backup.timer", validator=lambda value: value)

    def test_schedule_and_output_are_required_on_cli(self):
        for args in ([], ["--on-calendar", "daily"], ["--output", str(self.output)]):
            result = subprocess.run(["python3", str(MODULE), *args], capture_output=True, text=True)
            self.assertEqual(result.returncode, 2)
        self.assertFalse(self.output.exists())

    def test_resource_bounds_and_scope_of_service(self):
        service = (MODULE.parent / "learnharness-backup.service").read_text()
        self.assertIn("ConditionPathExists=/var/www/learnharness/private/backup.json", service)
        self.assertIn("backup.py backup --config /var/www/learnharness/private/backup.json", service)
        self.assertIn("Requisite=docker.service", service)
        self.assertIn("TimeoutStartSec=15min", service)
        self.assertIn("MemoryMax=512M", service)
        self.assertIn("CPUQuota=50%", service)
        self.assertNotIn("WantedBy=docker.service", service)
        self.assertNotIn("RequiredBy=docker.service", service)


if __name__ == "__main__":
    unittest.main()
