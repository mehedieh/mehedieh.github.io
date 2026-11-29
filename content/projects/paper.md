---
problem: "Most reading apps on Android are busy: bright interfaces, ads, accounts, and permissions they don't need. PAPER is a reader that gets out of the way, so a PDF or an EPUB feels like a printed paperback, and your books never leave your phone."
platform: "Android 8.0 (API 26) or newer"
---

## What it does

PAPER is an offline e-book reader for PDF and EPUB files. The reading page is calm and monochrome, with typography inspired by the Kindle Paperwhite; the rest of the app uses a restrained, glass-inspired style that stays out of the way.

## Reading PDFs

- Pixel-accurate page rendering, with a memory-bounded cache that re-renders sharper pages when you zoom in
- Single pages (with a slide, book-flip or no animation), two-page spreads, or continuous scrolling
- Fit to width, fit to page or actual size
- A text layer for long-press selection, highlights, full-text search and the document's outline

## Reading EPUBs

- EPUB 2 and EPUB 3 in a paged layout
- Your place stays put when you change the font, margins or spacing, and highlights re-anchor if the text shifts
- Progress is weighted by chapter length, and PAPER never invents page numbers the book doesn't have
- Footnotes open in a pop-up

## Notes and library

- Highlights in several colours, underlines, strikethroughs, notes and bookmarks, exportable to Markdown or plain text
- An **E-Ink mode** that draws highlights as grey shades and patterns, so they stay readable on e-paper screens
- A library with collections, covers and metadata, duplicate detection by SHA-256, and reading statistics with streaks and daily or weekly charts
- Text-to-speech, an app lock, a dark theme and JSON backup and restore of your library

## Bangla, done carefully

A font is only labelled as Bangla after PAPER checks that it really can render the script: Bengali glyphs, the hasanta, vowel signs and the shaping table that joins them. You can import your own fonts too.

## Private by design

- No account, no ads and **no network permission**: the app cannot go online
- No broad storage permission; books are opened only through Android's Storage Access Framework, so the app sees only the files you choose
- EPUB pages are served from a private origin, and every other request gets an empty response, so nothing inside a book can reach the internet

## How it is built

- **Kotlin**, **Jetpack Compose** and **Material 3**, structured as MVVM with repositories and a small hand-written dependency container
- **Room** stores the library, annotations, bookmarks, collections and reading sessions; **DataStore** holds settings
- PDFs are drawn by Android's built-in **PdfRenderer**, with **PdfBox-Android** for the text layer
- EPUBs go through a custom parser and are laid out in Android System WebView by a custom pagination runtime

## Status

PAPER is in active development and has no public release yet. The source is on [GitHub](https://github.com/mehedieh/PAPER) under the MIT licence; the README explains how to build it in Android Studio.
