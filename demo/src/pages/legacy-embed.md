---
title: Legacy Markdown embed
layout: ../layouts/Layout.astro
---

The original article introduces the player.

<figure class="original-player-figure">
  <iframe src="https://data-embed.example.test/video?first=1&amp;second=2" title='Legacy Markdown player' width="100%" style="aspect-ratio: 16 / 9;" loading="lazy" allowfullscreen></iframe>
  <figcaption>The caption stays with the original player.</figcaption>
</figure>

<figure class="original-image-figure">
  <a href="/images" aria-label="Open source image"><img src="/assets/replace-original.png" alt="Original diagram" width="400" height="240" loading="lazy" /></a>
  <figcaption class="original-caption">Original prose &amp; context. <a href='/article' rel="noopener">Original link</a> Keep this sentence.</figcaption>
</figure>

<video controls playsinline preload="metadata" poster="/assets/astro-wysiwyg-video-poster.png">
  <source src="/assets/astro-wysiwyg-demo.mp4" type="video/mp4" />
  <track kind="captions" src="/assets/astro-wysiwyg-demo.vtt" srclang="en" label="English" default />
</video>
