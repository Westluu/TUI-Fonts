# TUI-Fonts

Proof-of-concepts for rendering visually larger text in terminal UIs.

## Run

Ghostty / Kitty graphics demo:

```bash
npm run demo
```

Pass custom text:

```bash
npm run demo -- HI
```

Pass an icon codepoint:

```bash
npm run demo -- --font "JetBrainsMono Nerd Font" --codepoint F015
```

Pass the font family you use in Ghostty:

```bash
npm run demo -- --font "JetBrainsMono Nerd Font" HI
```

Or set it once:

```bash
export TUI_FONT_FAMILY="JetBrainsMono Nerd Font"
npm run demo -- HI
```

This demo does not use OSC 66. It rasterizes real native macOS text into a PNG and displays it with the Kitty graphics protocol over a `2`-row-tall terminal band.

The first older experiment is still available if you want to compare it:

```bash
npm run probe:osc66
npm run demo:osc66
```

Or try an icon with OSC 66 if your terminal font has that glyph:

```bash
npm run demo:osc66 -- --codepoint F015
```

The Ghostty graphics demo keeps the first milestone intentionally small:

- line 1 is normal text
- line 2 starts a 2-row-tall graphics-backed text band
- line 4 is normal text again

This is still terminal-native for now so we can prove the rendering approach before wiring it into OpenTUI layout.
