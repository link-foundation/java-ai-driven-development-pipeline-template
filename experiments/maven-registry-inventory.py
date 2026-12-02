"""Compare Maven resolution reports with current releases from Maven Central.

Generate each report with dependency:list and dependency:resolve-plugins, using
-Prelease -DexcludeArtifactIds=maven-site-plugin -DappendOutput=true and distinct
-DoutputFile paths. Append the coordinates from `Resolved artifact:` lines in
each `spotless:check -X` log. Pass each report alongside its POM. Use
--distribution for a separate inventory of the wrapper distribution libraries.
"""

import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import re
from urllib.request import urlopen
import xml.etree.ElementTree as ET
from zipfile import ZipFile


def artifacts(pom_path, report_path):
    versions = defaultdict(set)
    for line in report_path.read_text(encoding="utf-8").splitlines():
        fields = line.strip().split(maxsplit=1)
        if not fields or ":" not in fields[0]:
            continue
        group, artifact, *coordinate = fields[0].split(":")
        if coordinate[-1] in {"compile", "provided", "runtime", "test", "system"}:
            coordinate.pop()
        versions[f"{group}:{artifact}"].add(coordinate[-1])

    ns = {"m": "http://maven.apache.org/POM/4.0.0"}
    pom = ET.parse(pom_path)
    properties = {
        prop.tag.split("}")[-1]: prop.text for prop in pom.find("m:properties", ns)
    }
    for entry in pom.findall(".//m:dependency", ns) + pom.findall(".//m:plugin", ns):
        group = entry.findtext("m:groupId", "org.apache.maven.plugins", ns)
        artifact = entry.findtext("m:artifactId", namespaces=ns)
        version = entry.findtext("m:version", namespaces=ns)
        if version and version.startswith("${"):
            version = properties[version[2:-1]]
        if version:
            versions[f"{group}:{artifact}"].add(version)
    versions["com.google.googlejavaformat:google-java-format"].add(
        properties["google-java-format.version"]
    )
    return versions


def latest(name):
    group, artifact = name.split(":")
    url = f"https://repo.maven.apache.org/maven2/{group.replace('.', '/')}/{artifact}/maven-metadata.xml"
    with urlopen(url) as response:
        metadata = ET.parse(response)
    releases = [entry.text for entry in metadata.findall("versioning/versions/version")]
    stable = [
        version for version in releases
        if not re.search(r"alpha|beta|rc\d?|snapshot|milestone|preview|[.-]m\d", version, re.I)
        and not re.fullmatch(r"(?:19|20)\d{6}(?:\.\d+)?", version)
    ]
    release = metadata.findtext("versioning/release")
    version = release
    if stable and release not in stable:
        version = max(stable, key=lambda value: tuple(map(int, re.findall(r"\d+", value))))
    return url, version, bool(stable)


def distribution(home):
    versions = defaultdict(set)
    coordinates = {
        "aopalliance-1.0.jar": ("aopalliance:aopalliance", "1.0"),
        "guice-5.1.0-classes.jar": ("com.google.inject:guice", "5.1.0"),
        "javax.inject-1.jar": ("javax.inject:javax.inject", "1"),
    }
    jars = sorted([*home.glob("boot/*.jar"), *home.glob("lib/*.jar")])
    if not jars:
        raise ValueError(f"No Maven distribution JARs in {home}")
    for path in jars:
        with ZipFile(path) as jar:
            metadata = [
                name for name in jar.namelist()
                if name.startswith("META-INF/maven/") and name.endswith("/pom.properties")
            ]
            if len(metadata) == 1:
                values = dict(
                    line.split("=", 1) for line in jar.read(metadata[0]).decode().splitlines()
                    if not line.startswith("#") and "=" in line
                )
                name = f"{values['groupId']}:{values['artifactId']}"
                version = values["version"]
            elif path.name.startswith(("asm-", "jspecify-")):
                artifact, version = path.stem.split("-", 1)
                name = f"org.{'ow2.' if artifact == 'asm' else ''}{artifact}:{artifact}"
            else:
                name, version = coordinates[path.name]
        versions[name].add(version)
    return versions


def print_comparison(before, after):
    names = sorted(before.keys() | after.keys())
    print("| Maven artifact | Before | Latest release | After |")
    print("| --- | --- | --- | --- |")
    with ThreadPoolExecutor(max_workers=4) as pool:
        for name, (url, version, stable) in zip(names, pool.map(latest, names)):
            original = ", ".join(sorted(before[name])) or "—"
            updated = ", ".join(sorted(after[name])) or "—"
            note = "" if stable else " (prerelease only)"
            print(f"| [{name}]({url}) | {original} | {version}{note} | {updated} |")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before_pom", type=Path)
    parser.add_argument("before_report", type=Path)
    parser.add_argument("after_pom", type=Path)
    parser.add_argument("after_report", type=Path)
    parser.add_argument("--distribution", nargs=2, type=Path, metavar=("BEFORE", "AFTER"))
    args = parser.parse_args()
    print_comparison(artifacts(args.before_pom, args.before_report), artifacts(args.after_pom, args.after_report))
    if args.distribution:
        print("\n## Maven distribution libraries\n")
        print_comparison(*(distribution(home) for home in args.distribution))


if __name__ == "__main__":
    main()
