"""Build the independent macOS OCR engine from checksum-pinned upstream assets."""
import argparse
import hashlib
import os
import platform
from pathlib import Path
import shutil
import subprocess
import sys
import urllib.request

def options():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--arch", choices=("arm64", "x86_64"), required=True)
    return parser.parse_args()


ARCH = options().arch
cache = Path.home() / ".cache/zyshot/ocr-fallback" / ARCH
ROOT = Path(os.environ.get("ZYSHOT_OCR_BUILD_CACHE", cache)).resolve()
LEPT = "leptonica-1.85.0"
TESS = "tesseract-5.5.1"
ASSETS = {
    f"{LEPT}.tar.gz": (
        "https://codeload.github.com/DanBloomberg/leptonica/tar.gz/refs/tags/1.85.0",
        "c01376bce0379d4ea4bc2ec5d5cbddaa49e2f06f88242619ab8c059e21adf233",
    ),
    f"{TESS}.tar.gz": (
        "https://codeload.github.com/tesseract-ocr/tesseract/tar.gz/refs/tags/5.5.1",
        "a7a3f2a7420cb6a6a94d80c24163e183cf1d2f1bed2df3bbc397c81808a57237",
    ),
    "eng.traineddata": (
        "https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/4.1.0/eng.traineddata",
        "7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2",
    ),
    "chi_sim.traineddata": (
        "https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/4.1.0/chi_sim.traineddata",
        "a5fcb6f0db1e1d6d8522f39db4e848f05984669172e584e8d76b6b3141e1f730",
    ),
}


def run(*args):
    subprocess.run(args, check=True, cwd=ROOT, stdout=sys.stderr)


def verified_asset(name):
    url, expected = ASSETS[name]
    path = ROOT / name
    if not path.exists():
        with urllib.request.urlopen(url, timeout=90) as response:
            data = response.read()
        if hashlib.sha256(data).hexdigest() != expected:
            raise RuntimeError(f"Checksum mismatch: {name}")
        path.write_bytes(data)
    if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
        raise RuntimeError(f"Checksum mismatch: {path}")
    return path


def build(prefix):
    cmake = ["cmake"] if shutil.which("cmake") else ["uvx", "--from", "cmake==4.1.3", "cmake"]
    flags = [
        "-DCMAKE_BUILD_TYPE=Release", f"-DCMAKE_OSX_ARCHITECTURES={ARCH}",
        "-DCMAKE_OSX_DEPLOYMENT_TARGET=14.0", f"-DCMAKE_INSTALL_PREFIX={prefix}",
        "-DBUILD_SHARED_LIBS=OFF",
    ]
    # Upstream Tesseract selects SIMD sources from CMAKE_SYSTEM_PROCESSOR.
    cross = ARCH != platform.machine()
    if cross:
        flags += ["-DCMAKE_SYSTEM_NAME=Darwin", f"-DCMAKE_SYSTEM_PROCESSOR={ARCH}"]
    lept_build = f"build-lept-{ARCH}"
    tess_build = f"build-tess-{ARCH}"
    run(*cmake, "-S", LEPT, "-B", lept_build, *flags, *[
        f"-DENABLE_{extension}=OFF"
        for extension in ("ZLIB", "PNG", "GIF", "JPEG", "TIFF", "WEBP", "OPENJPEG")
    ])
    run(*cmake, "--build", lept_build, "--target", "install", "--parallel", "6")
    # The cross-build cannot execute the upstream configure probe.
    # Leptonica above is explicitly compiled without TIFF support.
    tiff_probe = ["-DLEPT_TIFF_RESULT=1"] if cross else []
    run(*cmake, "-S", TESS, "-B", tess_build, *flags, *tiff_probe, f"-DCMAKE_PREFIX_PATH={prefix}",
        "-DBUILD_TRAINING_TOOLS=OFF", "-DGRAPHICS_DISABLED=ON", "-DDISABLED_LEGACY_ENGINE=ON",
        "-DDISABLE_TIFF=ON", "-DDISABLE_ARCHIVE=ON", "-DDISABLE_CURL=ON")
    run(*cmake, "--build", tess_build, "--target", "install", "--parallel", "6")


def main():
    ROOT.mkdir(parents=True, exist_ok=True)
    for source in (LEPT, TESS):
        archive = verified_asset(f"{source}.tar.gz")
        if not (ROOT / source / "CMakeLists.txt").is_file():
            run("tar", "-xf", str(archive))
    prefix = ROOT / "runtime"
    binary = prefix / "bin/tesseract"
    if not binary.is_file():
        build(prefix)
    run("lipo", str(binary), "-verify_arch", ARCH)
    libraries = subprocess.check_output(["otool", "-L", str(binary)], text=True)
    if any(not line.strip().startswith(("/usr/lib/", "/System/Library/")) for line in libraries.splitlines()[1:]):
        raise RuntimeError("Fallback OCR must be portable across Macs")
    tessdata = prefix / "share/tessdata"
    if not (tessdata / "configs/tsv").is_file():
        raise RuntimeError("Fallback OCR is missing the TSV config")
    for language in ("eng", "chi_sim"):
        name = f"{language}.traineddata"
        shutil.copyfile(verified_asset(name), tessdata / name)
    print(prefix)


if __name__ == "__main__":
    main()
