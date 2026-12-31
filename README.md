# SwapExt

A small desktop app that converts files to another format of the same type. Conversion happens entirely on your own computer: nothing is uploaded, and it works offline.

Drop files or folders anywhere on the window, pick a format, and convert. Results are saved next to the originals or in a folder you choose, and existing files are never overwritten.

**[Download the Windows installer](https://github.com/burnerburnerburnerburnerburnerburner/SwapExt/releases/latest)**. It isn't code-signed, so Windows may warn about an unknown publisher.

## Supported formats

| Type | From | To |
|---|---|---|
| Image | jpg, png, webp, avif, gif, tiff, bmp, ico, svg, heic, psd, tga | jpg, png, webp, avif, gif, tiff, bmp, ico |
| Audio | mp3, wav, flac, m4a, ogg, opus, aac, aiff, wma, amr, ac3 | mp3, wav, flac, m4a, ogg, opus, aac, aiff, wma |
| Video | mp4, m4v, mov, mkv, webm, avi, wmv, flv, mpg, 3gp, ogv, mts, ts | mp4, mov, mkv, webm, avi, wmv |
| Document | docx, pdf, md, html, txt | pdf, docx, md, html, txt |
| Spreadsheet | xlsx, xlsm, xls, ods, csv, tsv | xlsx, xls, ods, csv, tsv |
| Data | json, yaml, toml, xml | json, yaml, toml, xml |
| Subtitles | srt, vtt, ass | srt, vtt, ass |
| Archive | zip, tar, tar.gz | zip, tar, tar.gz |

### What to expect

- **PDF** can be written from any document, but reading one recovers its text only, not its layout or images. Scanned PDFs have no text to recover.
- **Documents** keep their structure (headings, lists, tables, images), not their exact page design.
- **Spreadsheets** keep values and formulas, not styling or charts. CSV and TSV hold one sheet, so only the first is kept.
- **Photos** keep their date, camera details and location when the new format can store them. Remember that before sharing a converted photo.
- **Video** is copied without re-encoding when the new format allows it, which is quick and lossless.

The app mentions it on the file's row when something couldn't be carried over.

## Development

Requires [Node.js](https://nodejs.org) 22 or later.

```
npm install
npm start
```

| Command | |
|---|---|
| `npm test` | Converts between every pair of formats and checks the results |
| `npm run test:app` | Drives the real app: drag and drop, converting, cancelling, quitting |
| `npm run dist` | Builds an installer into `dist/` |

On Windows, run `npm run dist` from a folder with a short path; the installer tool can't handle paths over 260 characters.

To add a format, list it in `src/converter/formats.js` and handle it in that type's converter.

```
src/
  converter/   Conversion code, one file per type
  main/        Electron main process, and the separate process that runs conversions
  renderer/    The window
```

## Third-party software

SwapExt runs [FFmpeg](https://ffmpeg.org) as a separate program for audio, video, subtitles and some images. The build used, from [ffmpeg-static](https://github.com/eugeneware/ffmpeg-static), is licensed under the GPL.

## License

[MIT](LICENSE) for SwapExt's own code. Bundled third-party software keeps its own licenses.
