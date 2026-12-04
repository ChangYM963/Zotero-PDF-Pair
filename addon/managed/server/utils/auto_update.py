"""Zotero PDF Pair's bundled service is updated only with the add-on.

Replaces the upstream PDF2zh updater by guaguastandup and contributors.
See ../../PDF2zh-NOTICE.txt and ../../PDF2zh-LICENSE.txt.
No upstream announcement or update network requests are made here.
"""

def check_for_updates(local_version, update_source="github"):
    return None

def fetch_and_show_notices(local_version, update_source="github"):
    return None

def perform_update_optimized(root_path, local_version, expected_version=None, update_source="github"):
    raise RuntimeError("Update the bundled service by installing a new Zotero PDF Pair XPI.")
