import asyncio

import backend.main as main


def test_shutdown_race_closes_unscheduled_persistence_coroutine(monkeypatch):
    class OpenLoop:
        def is_closed(self):
            return False

        def is_running(self):
            return True

    coroutines = []

    async def persist(metrics, scores):
        return None

    def reject_schedule(coro, loop):
        coroutines.append(coro)
        raise RuntimeError("event loop closed during scheduling")

    monkeypatch.setattr(main, "_event_loop", OpenLoop())
    monkeypatch.setattr(main, "_push_and_persist", persist)
    monkeypatch.setattr(asyncio, "run_coroutine_threadsafe", reject_schedule)

    main._schedule_collector_persistence({"cpu_percent": 20}, None)

    assert len(coroutines) == 1
    assert coroutines[0].cr_frame is None


def test_stopped_loop_does_not_create_persistence_coroutine(monkeypatch):
    class StoppedLoop:
        def is_closed(self):
            return False

        def is_running(self):
            return False

    async def persist(metrics, scores):
        return None

    monkeypatch.setattr(main, "_event_loop", StoppedLoop())
    monkeypatch.setattr(main, "_push_and_persist", persist)

    main._schedule_collector_persistence({"cpu_percent": 20}, None)
