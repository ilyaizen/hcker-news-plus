# hcker.news+

hcker.news+ with preview images/Open Graph metadata, descriptions, zoom, position trends, and more — a FastAPI proxy that enriches [hcker.news](https://hcker.news) (itself a [Hacker News](https://news.ycombinator.com/) clone) stories with Open Graph imagery and metadata, then serves them to a browser extension that overlays the feed.

**Live:** [hn.is-ai-good-yet.com](https://hn.is-ai-good-yet.com)

![visual.hcker.news — daily top stories with thumbnails, favicons, descriptions, medals, and trend arrows](static/screenshot.png)

## Features

### Proxy & enrichment backend

- ✅ Proxies the hcker.news homepage and injects preview assets into the response
- ✅ Fetches Open Graph metadata (`og:image`, `og:description`) for every story
- ✅ Downloads and resizes images to a consistent 16:9 thumbnail (max 640px JPEG)
- ✅ Tracks each story's position trend over time (rising / falling / steady)
- ✅ Exposes story metadata and image assets through the hcker.news+ API
- ✅ Async SQLite persistence via SQLAlchemy + aiosqlite

## Tech Stack

- **Backend:** Python 3.10+, FastAPI, SQLAlchemy, aiosqlite, aiohttp, curl_cffi
- **Scraping:** curl_cffi (TLS fingerprint impersonation), BeautifulSoup4, Pillow, Playwright
- **Frontend:** Proxied hcker.news runtime; legacy HTML/Tailwind page (retired)
- **Database:** SQLite with async access

## Setup

> The proxy/scraper runs on Ubuntu. See [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) for the full operational guide. Commands below are VPS-only (Ubuntu/bash).

```bash
git clone https://github.com/ilyaizen/hcker-news-plus.git
cd hcker-news-plus
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --reload
```

Open `http://localhost:8000`.

### Browser extension

Load `hcker-news-plus-previews/` unpacked:

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked**
4. Select the `hcker-news-plus-previews/` directory
5. Open [hcker.news](https://hcker.news/)

See [`hcker-news-plus-previews/README.md`](hcker-news-plus-previews/README.md) for extension settings, keyboard shortcuts, and dev tests.

## Project Structure

| File                     | Purpose                                       |
| ------------------------ | --------------------------------------------- |
| `main.py`                | FastAPI app, routes, lifespan setup           |
| `hcker_proxy.py`         | hcker.news proxy with preview asset injection |
| `hn_scraper.py`          | Fetches top stories from the HN Firebase API  |
| `metadata.py`            | Open Graph parsing, image download/resize     |
| `database.py`            | Async persistence, trend calculation          |
| `residential_fetcher.py` | Headless Chrome fallback (nodriver, residential node)  |
| `filter_lists.py`        | Content-blocker filter list compilation       |
| `models.py`              | SQLAlchemy ORM models                         |
| `templates/`             | Legacy HTML templates                         |
| `static/`                | CSS, images, favicon                          |
| `hcker-news-plus-previews/`    | Chrome/Edge extension for hcker.news          |
| `scripts/`               | Residential-fetcher service + watchdog (Win)  |
| `docs/`                  | Deployment, node setup, rebrand runbooks      |

## Contributing

Contributions are welcome. Current focus is the hcker.news proxy, preview assets, and the hcker.news+ API.

## License

MIT
