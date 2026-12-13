"""Write an Emby Web index with only the Multi Window block changed to stdout."""

import argparse
import re
import sys
from pathlib import Path


START = b"<!-- EmbyMultiWindow:start -->"
END = b"<!-- EmbyMultiWindow:end -->"
VERSION = rb"[0-9]+(?:\.[0-9]+){2,3}"


def block(version, newline):
    # Emby exposes the same routes with /emby and /emby/emby prefixes.
    prefix = b"../emby/MultiWindow/"
    suffix = b"?v=" + version
    return newline.join((
        START,
        b'<link rel="stylesheet" href="' + prefix + b'entry.css' + suffix + b'">',
        b'<script defer src="' + prefix + b'bridge.js' + suffix + b'"></script>',
        b'<script defer src="' + prefix + b'entry.js' + suffix + b'"></script>',
        END,
    ))


def patch(data, version):
    newline = b"\r\n" if b"\r\n" in data else b"\n"
    if START in data or END in data:
        if data.count(START) != 1 or data.count(END) != 1:
            raise ValueError("入口标记不完整或重复")
        start = data.index(START)
        stop = data.index(END) + len(END)
        current = data[start:stop]
        found = re.search(rb"\?v=(" + VERSION + rb')"', current)
        if not found or current != block(found.group(1), newline):
            raise ValueError("入口内容已被修改")
        replacement = block(version, newline) if version else b""
        return data[:start] + replacement + data[stop:]
    if re.search(rb"/MultiWindow/(?:bridge\.js|entry\.(?:js|css))", data, re.I):
        raise ValueError("已有未标记的多画面入口")
    if not version:
        return data
    closes = list(re.finditer(rb"</body\s*>", data, re.I))
    if len(closes) != 1:
        raise ValueError("找不到唯一的 </body> 标签")
    # Append after existing plugins without parsing or re-serializing the document.
    at = closes[0].start()
    return data[:at] + block(version, newline) + data[at:]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("index", type=Path)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--install", type=lambda s: s.encode("ascii"))
    mode.add_argument("--remove", action="store_true")
    args = parser.parse_args()
    if args.install is not None and not re.fullmatch(VERSION, args.install):
        parser.error("版本号格式不正确")
    try:
        result = patch(args.index.read_bytes(), args.install)
    except ValueError as exc:
        sys.exit(f"{exc}，未修改 Emby Web。")
    sys.stdout.buffer.write(result)
