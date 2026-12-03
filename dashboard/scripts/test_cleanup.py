import json
import unittest
from unittest.mock import patch
from cleanup import cleanup
from cleanup import plan


def container(name, running=False, created="2026-01-01", health="healthy", image="agent-dashboard:0.4.2"):
    return {"Id": name, "Name": "/" + name, "Created": created, "Image": "sha256:" + name,
            "Config": {"Image": image, "Labels": {}},
            "State": {"Running": running, "Health": {"Status": health}}}


class RetentionTests(unittest.TestCase):
    def setUp(self):
        self.active = container("agent-dashboard-v0.4.3", True)
        self.old = container("agent-dashboard-v0.4.2", created="2026-01-02")
        self.stale = container("agent-dashboard-v0.4.1")

    def test_keeps_active_and_newest_rollback_only(self):
        unrelated = container("cashflow-portal", image="cashflow:current")
        active, rollback, stale = plan([self.stale, unrelated, self.active, self.old])
        self.assertEqual(active, self.active)
        self.assertEqual(rollback, self.old)
        self.assertEqual(stale, [self.stale])

    def test_explicit_rollback_wins_over_creation_order(self):
        _, rollback, stale = plan([self.active, self.old, self.stale], rollback=self.stale["Id"])
        self.assertEqual(rollback, self.stale)
        self.assertEqual(stale, [self.old])

    def test_preserves_recovery_if_no_healthy_active(self):
        for containers in [[self.old, self.stale], [container("agent-dashboard-v0.4.3", True, health="starting")], [self.active, container("agent-dashboard-v0.4.2", True)]]:
            with self.assertRaises(RuntimeError):
                plan(containers)

    def test_rejects_wrong_active_or_rollback(self):
        with self.assertRaises(RuntimeError):
            plan([self.active, self.old], active="unknown")
        with self.assertRaises(RuntimeError):
            plan([self.active, self.old], rollback="unknown")

    def test_temporary_resources_are_scoped_and_running_ones_preserved(self):
        smoke = container("agent-dashboard-smoke-42")
        running = container("agent-dashboard-test-43", True)
        impostor = container("agent-dashboard-smoke-44", image="other:latest")
        _, _, stale = plan([self.active, self.old, smoke, running, impostor])
        self.assertEqual(stale, [smoke])

    def test_apply_removes_only_unused_images_and_never_volumes(self):
        calls = []
        def fake_docker(*args):
            calls.append(args)
            if args[:2] == ("image", "ls") and "agent-dashboard" in args:
                return "\n".join(json.dumps({"Repository": "agent-dashboard", "Tag": tag, "ID": image}) for tag, image in [("active", self.active["Image"]), ("rollback", self.old["Image"]), ("obsolete", "sha256:unused")])
            return ""
        with patch("cleanup.inventory", side_effect=[[self.active, self.old, self.stale], [self.active, self.old]]), patch("cleanup.docker", side_effect=fake_docker):
            cleanup(apply=True)
        mutations = [c for c in calls if c[0] in ("rm", "update") or c[:2] == ("image", "rm")]
        self.assertEqual(mutations, [("update", "--restart=no", self.old["Id"]), ("rm", self.stale["Id"]), ("image", "rm", "agent-dashboard:obsolete")])

    def test_preview_performs_no_mutations(self):
        with patch("cleanup.inventory", return_value=[self.active, self.old, self.stale]), patch("cleanup.docker", return_value="") as docker:
            cleanup()
        self.assertTrue(all(call.args[:2] == ("image", "ls") for call in docker.call_args_list))


if __name__ == "__main__":
    unittest.main()
