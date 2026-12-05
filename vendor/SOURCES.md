# Browser conversion engine

The site serves the unmodified single-thread ESM build of `@ffmpeg/core` 0.12.10 and the unmodified ESM JavaScript loader from `@ffmpeg/ffmpeg` 0.12.15. These two components were published together in the [upstream v12.15 release](https://github.com/ffmpegwasm/ffmpeg.wasm/releases/tag/v12.15).

- Core license: [GNU GPL version 2 or later](core/COPYING.GPLv2.txt).
- Loader license: [MIT](ffmpeg/LICENSE.txt).
- Corresponding source and build scripts: [FFmpeg.wasm v12.15 source archive](https://github.com/ffmpegwasm/ffmpeg.wasm/archive/refs/tags/v12.15.tar.gz). The upstream [build recipe](core/BUILD.Dockerfile.txt) and [build settings](https://github.com/ffmpegwasm/ffmpeg.wasm/tree/v12.15/build) identify the FFmpeg source revision, codec libraries, Emscripten version, and build scripts used for the distributed core.
