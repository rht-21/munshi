import os
import shutil

os.environ.setdefault("MUNSHI_HOME", "/tmp/munshi-test-home")
os.environ["MUNSHI_HEADLESS"] = "1"
os.environ["MUNSHI_NO_SANDBOX"] = "1"

# Use a system Chrome when Playwright's own Chromium isn't installed.
CHROME = os.environ.get("MUNSHI_TEST_CHROME") or shutil.which("google-chrome") or shutil.which("chromium") or ""
