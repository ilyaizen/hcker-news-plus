# Rename Migration: visual-hn → hcker-news-plus

Code, GitHub repo, extension dir, and DB filename now use the new names. Live
boxes keep the old names until the steps below run. Do the VPS first. Do not
`git pull` the new code on a box before running its steps: the new
`database.py` opens `hcker_news_plus.db` and will create an empty DB if the
old one was not moved.

GitHub already renamed `ilyaizen/visual-hn` → `ilyaizen/hcker-news-plus`; old
URLs redirect. Display brand is `hcker.news+`. `VHN_*` env vars, `.vhn-*`
CSS classes, JS globals, and localStorage keys did **not** change.

## Renames at a glance

| Surface | Old | New |
|---|---|---|
| GitHub repo | `ilyaizen/visual-hn` | `ilyaizen/hcker-news-plus` |
| Repo dir (VPS) | `/srv/apps/visual-hn` | `/srv/apps/hcker-news-plus` |
| systemd unit | `visual-hn.service` | `hcker-news-plus.service` |
| Watchdog units + script | `visual-hn-chromium-watchdog.*`, `/usr/local/sbin/visual-hn-chromium-watchdog.sh` | `hcker-news-plus-chromium-watchdog.*`, `/usr/local/sbin/hcker-news-plus-chromium-watchdog.sh` |
| SQLite DB file | `visual_hn.db` | `hcker_news_plus.db` |
| Repo dir (node) | `D:\Projects\visual-hn` | `D:\Projects\hcker-news-plus` |
| Scheduled tasks | `VHN-ResidentialFetcher(-Watchdog)` | `HNP-ResidentialFetcher(-Watchdog)` |
| Extension dir + asset route | `visual-hn-previews/` at `/visual-hn-previews/*` | `hcker-news-plus-previews/` at `/hcker-news-plus-previews/*` |

## VPS (Ubuntu, production)

```bash
# 1. Stop timer and service
sudo systemctl disable --now visual-hn-chromium-watchdog.timer
sudo systemctl stop visual-hn

# 2. Move repo dir and DB (service must stay stopped)
sudo mv /srv/apps/visual-hn /srv/apps/hcker-news-plus
sudo mv /srv/apps/hcker-news-plus/visual_hn.db /srv/apps/hcker-news-plus/hcker_news_plus.db

# 3. Rename unit + drop-ins and rewrite paths
sudo mv /etc/systemd/system/visual-hn.service /etc/systemd/system/hcker-news-plus.service
sudo mv /etc/systemd/system/visual-hn.service.d /etc/systemd/system/hcker-news-plus.service.d
sudo sed -i 's|/srv/apps/visual-hn|/srv/apps/hcker-news-plus|g' /etc/systemd/system/hcker-news-plus.service /etc/systemd/system/hcker-news-plus.service.d/*

# 4. Rename watchdog script + units and rewrite references
sudo mv /usr/local/sbin/visual-hn-chromium-watchdog.sh /usr/local/sbin/hcker-news-plus-chromium-watchdog.sh
sudo sed -i 's|visual-hn|hcker-news-plus|g; s|TAG="vhn-chromium-watchdog"|TAG="hnp-chromium-watchdog"|' /usr/local/sbin/hcker-news-plus-chromium-watchdog.sh
sudo mv /etc/systemd/system/visual-hn-chromium-watchdog.service /etc/systemd/system/hcker-news-plus-chromium-watchdog.service
sudo mv /etc/systemd/system/visual-hn-chromium-watchdog.timer /etc/systemd/system/hcker-news-plus-chromium-watchdog.timer
sudo sed -i 's|visual-hn|hcker-news-plus|g' /etc/systemd/system/hcker-news-plus-chromium-watchdog.service /etc/systemd/system/hcker-news-plus-chromium-watchdog.timer

# 5. Pull the renamed code and repoint the remote
cd /srv/apps/hcker-news-plus
git remote set-url origin https://github.com/ilyaizen/hcker-news-plus.git
git fetch origin && git switch main && git pull --ff-only origin main

# 6. Fix venv script shebangs that still point at the old dir (optional; python -m still works)
grep -l '/srv/apps/visual-hn' .venv/bin/* 2>/dev/null | xargs -r sed -i 's|/srv/apps/visual-hn|/srv/apps/hcker-news-plus|g'

# 7. Start new units
sudo systemctl daemon-reload
sudo systemctl enable --now hcker-news-plus.service
sudo systemctl enable --now hcker-news-plus-chromium-watchdog.timer

# 8. Verify
systemctl is-active hcker-news-plus.service hcker-news-plus-chromium-watchdog.timer
systemctl list-timers --all | grep hcker-news-plus
ls -l /srv/apps/hcker-news-plus/hcker_news_plus.db
sudo journalctl -u hcker-news-plus -n 50 --no-pager
ls /etc/systemd/system | grep -E 'visual-hn|vhn' || echo "no old units left"
```

The service must report `active` and the DB size must match the pre-move size
(it is moved, not recreated). A fresh 0-byte DB means step 2 was missed.

## Residential node (Windows)

```powershell
# Remove old task names if present
Unregister-ScheduledTask -TaskName 'VHN-ResidentialFetcher-Watchdog' -Confirm:$false -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName 'VHN-ResidentialFetcher' -Confirm:$false -ErrorAction SilentlyContinue

cd D:\Projects\hcker-news-plus
.\scripts\register-task.ps1
```

In Chrome, reload the unpacked extension from
`D:\Projects\hcker-news-plus\hcker-news-plus-previews` (`chrome://extensions`
→ Reload; the old directory path is gone).

## Rollback

Stop the new units, reverse the `mv` steps, rename the DB back, restore the
systemd unit and watchdog names, `systemctl daemon-reload`, start the old
units, and `git reset --hard <pre-rename-sha>` in the checkout.
