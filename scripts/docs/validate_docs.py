#!/usr/bin/env python3
"""Validate Dormex Markdown documentation, local screenshots, nav targets, Mermaid blocks, and secrets."""

from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path

ROOT = Path.cwd()
DOCS_DIR = ROOT / "docs"
MKDOCS_YML = ROOT / "mkdocs.yml"

VALID_MERMAID_HEADERS = (
    "flowchart",
    "sequenceDiagram",
    "graph",
    "stateDiagram",
    "stateDiagram-v2",
    "classDiagram",
    "erDiagram",
    "gantt",
    "pie",
    "mindmap",
    "gitGraph",
)

SECRET_PATTERNS = [
    re.compile(r"mongodb\+srv://(?!user:password@cluster\.example\.|<|\.\.\.)[^\s'\"`]+", re.I),
    re.compile(r"sk-[a-zA-Z0-9]{20,}"),
    re.compile(r"ghp_[a-zA-Z0-9]{20,}"),
    re.compile(r"github_pat_[a-zA-Z0-9_]{20,}"),
    re.compile(r"AIza[a-zA-Z0-9_-]{20,}"),
    re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----"),
    re.compile(r"Showcase(?:OwnerPass|Chief|Office|Warden|Deputy|Student)", re.I),
]

LINK_RE = re.compile(r"(!?)\[[^\]]*\]\(([^)#\s]+)(?:#[^)]*)?\)")
MERMAID_RE = re.compile(r"```mermaid\r?\n(.*?)```", re.S)
FENCE_RE = re.compile(r"```[\s\S]*?```")
NAV_MD_RE = re.compile(r":\s+([A-Za-z0-9_./-]+\.md)\s*$")


def strip_code_fences_preserving_mermaid(text: str) -> str:
    """Remove non-mermaid fenced blocks so code examples aren't misread as Markdown links."""

    def repl(match: re.Match[str]) -> str:
        block = match.group(0)
        return "" if not block.startswith("```mermaid") else ""

    return FENCE_RE.sub(repl, text)


def validate_mkdocs_nav() -> tuple[list[str], int]:
    errors: list[str] = []
    nav_count = 0
    if not MKDOCS_YML.exists():
        return (["Missing mkdocs.yml"], 0)

    lines = MKDOCS_YML.read_text(encoding="utf-8").splitlines()
    in_nav = False
    seen_targets: dict[str, int] = {}
    for lineno, line in enumerate(lines, start=1):
        if line.strip() == "nav:":
            in_nav = True
            continue
        if in_nav and line and not line.startswith(" ") and not line.startswith("#"):
            in_nav = False
        if not in_nav:
            continue
        m = NAV_MD_RE.search(line)
        if m:
            nav_count += 1
            rel = m.group(1)
            target = DOCS_DIR / rel
            if not target.is_file():
                errors.append(f"mkdocs.yml:{lineno}: nav target missing: docs/{rel}")
            norm_rel = rel.replace("\\", "/")
            if norm_rel in seen_targets:
                errors.append(
                    f"mkdocs.yml:{lineno}: duplicate nav target docs/{rel} "
                    f"(already listed at line {seen_targets[norm_rel]})"
                )
            else:
                seen_targets[norm_rel] = lineno

    # Detect sibling index.md + README.md collisions (MkDocs maps both to index.html and excludes README.md)
    for dirpath, _dirnames, filenames in os.walk(DOCS_DIR):
        lower_map = {name.lower(): name for name in filenames}
        if "index.md" in lower_map and "readme.md" in lower_map:
            rel_dir = Path(dirpath).relative_to(ROOT).as_posix()
            errors.append(
                f"{rel_dir}: conflicting '{lower_map['index.md']}' and '{lower_map['readme.md']}' "
                "(MkDocs excludes README.md under strict mode)"
            )

    return (errors, nav_count)


def validate_markdown_files() -> dict:
    errors: list[str] = []
    warnings: list[str] = []
    md_files = sorted(DOCS_DIR.rglob("*.md"))
    root_readme = ROOT / "README.md"
    if root_readme.is_file():
        md_files.append(root_readme)

    image_refs = 0
    link_refs = 0
    mermaid_blocks = 0

    for md_path in md_files:
        rel_md = md_path.relative_to(ROOT).as_posix()
        text = md_path.read_text(encoding="utf-8")

        # 1. Secret scan (full text including code fences)
        for pat in SECRET_PATTERNS:
            if pat.search(text):
                errors.append(f"{rel_md}: matched forbidden secret pattern {pat.pattern}")

        # 2. Mermaid validation
        for idx, m in enumerate(MERMAID_RE.finditer(text), start=1):
            mermaid_blocks += 1
            body = m.group(1).strip()
            if not body:
                errors.append(f"{rel_md}: mermaid block #{idx} is empty")
                continue
            header = body.splitlines()[0].strip()
            if not any(header.startswith(kw) for kw in VALID_MERMAID_HEADERS):
                errors.append(f"{rel_md}: mermaid block #{idx} invalid header '{header}'")
            if body.count('"') % 2 != 0:
                errors.append(f"{rel_md}: mermaid block #{idx} has unbalanced double quotes")

        # 3. Relative link & local screenshot validation
        cleaned = strip_code_fences_preserving_mermaid(text)
        for m in LINK_RE.finditer(cleaned):
            is_img = m.group(1) == "!"
            target = m.group(2).strip()
            if (
                target.startswith("http://")
                or target.startswith("https://")
                or target.startswith("mailto:")
                or target.startswith("/")
            ):
                continue
            if is_img:
                image_refs += 1
            else:
                link_refs += 1

            resolved = (md_path.parent / target).resolve()
            if not resolved.exists():
                kind = "image" if is_img else "link"
                errors.append(f"{rel_md}: broken local {kind} '{target}'")
            elif is_img and not str(resolved).startswith(str(ROOT.resolve())):
                errors.append(f"{rel_md}: image escapes repository root '{target}'")

    # 4. Ensure screenshots are referenced in UI_SHOWCASE.md
    showcase_text = (DOCS_DIR / "UI_SHOWCASE.md").read_text(encoding="utf-8") if (DOCS_DIR / "UI_SHOWCASE.md").exists() else ""
    screenshots_dir = DOCS_DIR / "screenshots"
    disk_shots = sorted(screenshots_dir.rglob("*.png")) if screenshots_dir.exists() else []
    unreferenced = [
        p.relative_to(ROOT).as_posix()
        for p in disk_shots
        if p.relative_to(DOCS_DIR).as_posix() not in showcase_text
    ]
    if unreferenced:
        warnings.append(f"{len(unreferenced)} screenshots not referenced in docs/UI_SHOWCASE.md")

    # 5. Also ensure mkdocs.yml itself contains no secret patterns
    if MKDOCS_YML.exists():
        mk_txt = MKDOCS_YML.read_text(encoding="utf-8")
        for pat in SECRET_PATTERNS:
            if pat.search(mk_txt):
                errors.append(f"mkdocs.yml: matched forbidden secret pattern {pat.pattern}")

    return {
        "markdownFilesScanned": len(md_files),
        "localImageRefsChecked": image_refs,
        "localLinkRefsChecked": link_refs,
        "mermaidBlocksChecked": mermaid_blocks,
        "screenshotsOnDisk": len(disk_shots),
        "unreferencedScreenshots": unreferenced,
        "errors": errors,
        "warnings": warnings,
    }


def main() -> int:
    nav_errors, nav_count = validate_mkdocs_nav()
    stats = validate_markdown_files()
    all_errors = nav_errors + stats["errors"]

    report = {
        "ok": len(all_errors) == 0,
        "mkdocsNavEntries": nav_count,
        **stats,
        "errors": all_errors,
    }
    print(json.dumps(report, indent=2))
    return 0 if not all_errors else 1


if __name__ == "__main__":
    sys.exit(main())
