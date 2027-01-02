# Raspberry Pi setup

Setup for a Raspberry Pi with the official touchscreen, running the app in
Chromium.

## Install Korean, Japanese and Chinese text on a new OS

```bash
sudo apt update
sudo apt install fonts-nanum        # Korean only, small (~20 MB)
# or, for Korean + Japanese + Chinese:
# sudo apt install fonts-noto-cjk   # larger (~100+ MB)
fc-cache -f
```

Then close Chromium completely and open it again. Reloading the page isn't
enough, because Chromium reads its font list when it starts. If Chromium
runs in kiosk mode from autostart, reboot the Pi.

**Check:** `fc-list :lang=ko` should list at least one font.

**Notes:**

- You don't need to change the system locale or language to *show* Korean.
  You only need that to *type* Korean on the Pi, which also needs an input
  method such as `ibus-hangul`.
- If the text is still blank after this, the page's CSS may set a
  `font-family` that stops Chromium from falling back to the new font.
  Check the client CSS next.
