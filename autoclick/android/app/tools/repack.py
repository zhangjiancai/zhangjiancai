#!/usr/bin/env python3
"""Repackage the aapt2-linked APK with classes.dex appended.

Usage:
    python repack.py <base.apk> <classes.dex> <out.apk>

Android 11+ refuses to install an APK whose resources.arsc entry is deflated, and
aapt2 does not guarantee that layout. This script rebuilds the archive so that:
  * resources.arsc is STORED (uncompressed),
  * everything else is deflated,
  * classes.dex is added,
  * META-INF from the unsigned base APK is dropped (apksigner re-signs afterwards).
zipalign must still be run afterwards to 4-byte align the stored resources.arsc.
"""

import os
import sys
import zipfile

# Fixed timestamp: reproducible archives, and avoids zipfile rejecting dates < 1980.
_DATE_TIME = (2020, 1, 1, 0, 0, 0)


def main() -> int:
    if len(sys.argv) != 4:
        print(__doc__)
        return 2
    base_apk, dex_path, out_apk = sys.argv[1], sys.argv[2], sys.argv[3]

    if not os.path.isfile(base_apk):
        print(f"ERROR: base apk not found: {base_apk}")
        return 1
    if not os.path.isfile(dex_path):
        print(f"ERROR: classes.dex not found: {dex_path}")
        return 1

    if os.path.exists(out_apk):
        os.remove(out_apk)

    entries = 0
    with zipfile.ZipFile(base_apk, "r") as zin:
        with zipfile.ZipFile(out_apk, "w", allowZip64=True) as zout:
            for info in zin.infolist():
                name = info.filename
                if name.startswith("META-INF/"):
                    continue
                data = zin.read(name)
                zinfo = zipfile.ZipInfo(name, date_time=_DATE_TIME)
                zinfo.external_attr = info.external_attr
                if name == "resources.arsc":
                    zinfo.compress_type = zipfile.ZIP_STORED
                else:
                    zinfo.compress_type = zipfile.ZIP_DEFLATED
                zout.writestr(zinfo, data)
                entries += 1

            with open(dex_path, "rb") as f:
                dex_data = f.read()
            zinfo = zipfile.ZipInfo("classes.dex", date_time=_DATE_TIME)
            zinfo.compress_type = zipfile.ZIP_DEFLATED
            zout.writestr(zinfo, dex_data)
            entries += 1

    # Sanity report
    with zipfile.ZipFile(out_apk) as zf:
        arsc = zf.getinfo("resources.arsc")
        dex = zf.getinfo("classes.dex")
        if arsc.compress_type != zipfile.ZIP_STORED:
            print("ERROR: resources.arsc was not stored uncompressed")
            return 1
        print(f"packaged {entries} entries: resources.arsc stored ({arsc.file_size} bytes), "
              f"classes.dex {dex.file_size} bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main())
