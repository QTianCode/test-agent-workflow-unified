import sys

from app.workflow.cli import main
from app.workflow.wizard import run_wizard


if __name__ == "__main__":
    raise SystemExit(run_wizard() if len(sys.argv) == 1 else main())
