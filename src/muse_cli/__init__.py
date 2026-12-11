"""muse-cli: talk to your personal muse.ai AI agent from the terminal."""
import os

__version__ = "0.3.32"


def build_stamp():
    """Version plus where this copy is installed from.

    Old and new installs report the same version between releases, so
    the package/bridge paths are what tell them apart (a checkout vs a
    uv-tool install vs PyPI). The TUI footer and `muse-cli --version`
    show this; ping/connect carry it too.
    """
    package_path = os.path.dirname(os.path.abspath(__file__))
    return {"version": __version__,
            "package_path": package_path,
            "bridge_path": os.path.join(package_path, "bridge.py")}
