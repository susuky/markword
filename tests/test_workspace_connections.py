import os
import subprocess
import sys
from pathlib import Path
from textwrap import dedent


def test_parallel_wal_read_connections_finish_without_blocking_each_other(tmp_path):
    program = dedent("""\
        from concurrent.futures import ThreadPoolExecutor
        from threading import Barrier

        from backend.workspace import SaveDraft, database, update_draft

        update_draft("current", SaveDraft(content="shared note", expectedVersion=None))
        readers_ready = Barrier(8)

        def read_repeatedly(_):
            for iteration in range(500):
                with database() as connection:
                    row = connection.execute("SELECT content FROM drafts WHERE id = 'current'").fetchone()
                    assert row["content"] == "shared note"
                    if iteration == 0:
                        # Every reader must enter its transaction before any can close it.
                        readers_ready.wait(timeout=10)
            return 500

        with ThreadPoolExecutor(max_workers=8) as executor:
            assert list(executor.map(read_repeatedly, range(8))) == [500] * 8
        """)
    result = subprocess.run(
        [sys.executable, "-c", program],
        cwd=Path(__file__).resolve().parents[1],
        env={**os.environ, "MARKWORD_DATABASE_PATH": str(tmp_path / "parallel.sqlite3")},
        capture_output=True, text=True, timeout=30,
    )
    assert result.returncode == 0, result.stdout + result.stderr
