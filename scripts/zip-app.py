#!/usr/bin/env python3
"""把 .app 等文件打成 zip：中文文件名按 UTF-8 标记记录；保留符号链接和可执行权限（Mac 应用的 Framework 依赖它们）。
用法：python3 zip-app.py 输出.zip 文件或目录...（相对当前目录）"""
import os, stat, sys, zipfile, time

def add(z, path):
    st = os.lstat(path)
    t = time.localtime(max(st.st_mtime, 315532800))[:6]
    if stat.S_ISLNK(st.st_mode):
        zi = zipfile.ZipInfo(path, t); zi.create_system = 3
        zi.external_attr = (stat.S_IFLNK | 0o755) << 16
        z.writestr(zi, os.readlink(path), compress_type=zipfile.ZIP_STORED)
    elif stat.S_ISDIR(st.st_mode):
        zi = zipfile.ZipInfo(path.rstrip('/') + '/', t); zi.create_system = 3
        zi.external_attr = (stat.S_IFDIR | (st.st_mode & 0o777)) << 16 | 0x10
        z.writestr(zi, b'')
        for name in sorted(os.listdir(path)):
            add(z, os.path.join(path, name))
    else:
        zi = zipfile.ZipInfo(path, t); zi.create_system = 3
        zi.external_attr = (stat.S_IFREG | (st.st_mode & 0o777)) << 16
        with open(path, 'rb') as f:
            z.writestr(zi, f.read(), compress_type=zipfile.ZIP_DEFLATED, compresslevel=6)

out, items = sys.argv[1], sys.argv[2:]
with zipfile.ZipFile(out, 'w') as z:
    for it in items:
        add(z, it)
