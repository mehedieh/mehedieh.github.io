---
problem: "Small shops and wholesalers need to know what is in stock and what they really earned, but most inventory tools need an account and a constant connection. Ventory Pro keeps the whole business on an Android phone and works fully offline."
platform: "Android 8.0+ · phones and tablets"
---

## What it does

Ventory Pro records products, stock movements, sales, purchases, customers, suppliers and expenses, then turns them into a dashboard and reports. Every quantity change goes through one stock ledger, so the history always adds up.

The app's homepage, with its [Privacy Policy](/Ventry-Pro/privacy/) and [Terms of Service](/Ventry-Pro/terms/), is at [mehedieh.cv/Ventry-Pro](/Ventry-Pro/).

## Key features

- **Products and stock** — SKUs, barcodes, categories, photos, units, low-stock alerts and a full movement log
- **Sales and purchases** — invoices with discounts and tax, purchase bills with landed-cost allocation, returns and dues
- **Real profit** — profit & loss with weighted-average cost, stock losses and expenses
- **Reports** — PDF and CSV exports
- **Backup** — versioned, checksummed backups to a file or a private Google Drive app folder, with safe restore and rollback
- **Premium licensing** — Ed25519-signed license tokens bound to one device and verified offline, managed from a private admin panel on Vercel and Supabase

## How it's built

Kotlin, Jetpack Compose, Hilt, Room and DataStore in an MVVM structure. Money is stored as integer paisa and quantities as milli-units to avoid rounding errors. APKs are built and tested by GitHub Actions.
