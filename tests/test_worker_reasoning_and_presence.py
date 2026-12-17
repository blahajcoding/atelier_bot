import asyncio
import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import discord

from atelier_agent import cog as cog_mod
from atelier_agent import runtime as runtime_mod
from atelier_agent.store import Store


class WorkerReasoningBudgetTests(unittest.TestCase):
    def test_worker_flags_use_high_thinking_and_chat_stays_low(self):
        pi_idx = runtime_mod.PI_FLAGS.index("--thinking")
        self.assertEqual(runtime_mod.PI_FLAGS[pi_idx + 1], "low")

        worker_idx = runtime_mod.WORKER_FLAGS.index("--thinking")
        self.assertEqual(runtime_mod.WORKER_FLAGS[worker_idx + 1], "high")
        self.assertGreaterEqual(runtime_mod.MAX_JOB_THINKING_CHARS, 200_000)
        self.assertIn("get_user_status", runtime_mod.ATELIER_TOOLS.split(","))

    def test_worker_thinking_env_override_applies_in_run_job(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg = runtime_mod.RuntimeConfig(
                provider="test",
                model="test-model",
                api_key="sk-test",
                exa_api_key=None,
                db_path=str(Path(tmp) / "db.sqlite"),
                data_dir=tmp,
                system_prompt="sys",
                guild_id=123,
            )
            rt = runtime_mod.AgentRuntime(pi_bin="/bin/true")
            captured: dict = {}

            async def fake_start(args, cwd, env, config, *, label):
                captured["args"] = args
                raise runtime_mod.AgentError("stop-test")

            async def run():
                with patch.dict(os.environ, {"ATELIER_WORKER_THINKING": "xhigh"}):
                    with patch.object(rt, "_start", side_effect=fake_start):
                        with self.assertRaises(runtime_mod.AgentError):
                            await rt.run_job(7, cfg, "build a 3d terrain map")

            asyncio.run(run())
            args = captured["args"]
            self.assertEqual(args.count("--thinking"), 1)
            self.assertEqual(args[args.index("--thinking") + 1], "xhigh")

            with patch.dict(os.environ, {"ATELIER_WORKER_THINKING": "bogus"}):
                self.assertEqual(runtime_mod._worker_thinking_level(), "high")


class ActivityFormattingAndPresenceStoreTests(unittest.TestCase):
    def test_bot_enables_presences_intent(self):
        bot_source = (Path(__file__).resolve().parent.parent / "bot.py").read_text(encoding="utf-8")
        self.assertIn("presences=True", bot_source)

    def test_format_member_activities_handles_discord_types(self):
        custom = discord.CustomActivity(name="building a 3d map", emoji="🗺️")
        spotify = discord.Spotify(
            sync_id="track123",
            session_id="sess123",
            party={"id": "spotify:1"},
            timestamps={"start": 0, "end": 180000},
            details="365",
            state="Charli xcx",
            assets={"large_text": "BRAT"},
        )
        game = discord.Game(name="Blender")
        streaming = discord.Streaming(
            name="Twitch",
            url="https://twitch.tv/atelier",
            details="late night shaders",
            state="Blender",
        )
        watching = discord.Activity(
            type=discord.ActivityType.watching,
            name="YouTube",
            details="DEM elevation tutorial",
            state="4K",
        )

        formatted = cog_mod._format_member_activities([custom, spotify, game, streaming, watching])
        self.assertEqual(
            formatted,
            [
                'custom status: "🗺️ building a 3d map"',
                'listening to Spotify: "365" by Charli xcx (album: BRAT)',
                "playing Blender",
                'streaming "late night shaders" (playing Blender, on Twitch)',
                "watching YouTube - DEM elevation tutorial (4K)",
            ],
        )

    def test_store_presence_lifecycle_and_optout_cleanup(self):
        with tempfile.TemporaryDirectory() as tmp:
            st = Store(Path(tmp) / "atelier.sqlite")
            try:
                st.set_opt(101, "in")
                st.set_opt(202, "in")
                st.upsert_presence(101, 42, "online", ["playing Blender"])
                st.upsert_presence(202, 42, "idle", [])
                self.assertEqual(st.get_presence(101)[:2], ("online", ["playing Blender"]))

                st.sync_presences(42, [(101, "dnd", ['custom status: "heads down"'])])
                self.assertEqual(st.get_presence(101)[:2], ("dnd", ['custom status: "heads down"']))
                self.assertIsNone(st.get_presence(202))

                st.set_opt(101, "out")
                self.assertIsNone(st.get_presence(101))
            finally:
                st._db.close()

    def test_presence_sync_helpers_respect_opt_in_and_bots(self):
        with tempfile.TemporaryDirectory() as tmp:
            st = Store(Path(tmp) / "atelier.sqlite")
            st.set_opt(10, "in")
            st.set_opt(20, "out")
            guild = SimpleNamespace(id=999, members=[])
            m_in = SimpleNamespace(
                id=10,
                name="juniper",
                global_name="Juniper",
                bot=False,
                guild=guild,
                status=discord.Status.online,
                activities=[discord.Game(name="Figma")],
            )
            m_out = SimpleNamespace(
                id=20,
                name="optedout",
                global_name="OptedOut",
                bot=False,
                guild=guild,
                status=discord.Status.online,
                activities=[discord.Game(name="Secret")],
            )
            m_never = SimpleNamespace(
                id=30,
                name="never",
                global_name="Never",
                bot=False,
                guild=guild,
                status=discord.Status.idle,
                activities=[],
            )
            m_bot = SimpleNamespace(
                id=40,
                name="nib",
                global_name="Nib",
                bot=True,
                guild=guild,
                status=discord.Status.online,
                activities=[discord.CustomActivity(name="i'm gay")],
            )
            guild.members = [m_in, m_out, m_never, m_bot]

            old_store, old_guild = cog_mod.store, cog_mod._guild_id
            cog_mod.store, cog_mod._guild_id = st, 999
            try:
                cog_mod._sync_presences_from_guild(guild)
                self.assertEqual(st.get_presence(10)[:2], ("online", ["playing Figma"]))
                self.assertIsNone(st.get_presence(20))
                self.assertIsNone(st.get_presence(30))
                self.assertIsNone(st.get_presence(40))

                m_in.status = discord.Status.dnd
                m_in.activities = [discord.CustomActivity(name="rendering")]
                cog_mod._sync_member_presence(m_in)
                self.assertEqual(st.get_presence(10)[:2], ("dnd", ['custom status: "rendering"']))
            finally:
                cog_mod.store, cog_mod._guild_id = old_store, old_guild
                st._db.close()


if __name__ == "__main__":
    unittest.main()
