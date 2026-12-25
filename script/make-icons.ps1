# Generate app and tray icons from assets/images/favicon.png
Add-Type -AssemblyName System.Drawing
$root = Split-Path -Parent $PSScriptRoot
$src = Join-Path $root 'assets\images\favicon.png'
$build = Join-Path $root 'build'
New-Item -ItemType Directory -Force -Path $build | Out-Null

function Resize-Png([int]$size, [string]$outPath) {
  $img = [System.Drawing.Image]::FromFile($src)
  try {
    $bmp = New-Object System.Drawing.Bitmap($size, $size)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.Clear([System.Drawing.Color]::Transparent)
    $g.DrawImage($img, 0, 0, $size, $size)
    $g.Dispose()
    $bmp.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
  } finally { $img.Dispose() }
}

Resize-Png 512 (Join-Path $build 'icon.png')
foreach ($s in 16, 32, 48, 64, 128, 256) {
  Resize-Png $s (Join-Path $build "icon-$s.png")
}

function Make-Tray([string]$name, [string]$dotColor) {
  $size = 32
  $bmp = New-Object System.Drawing.Bitmap($size, $size)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.Clear([System.Drawing.Color]::Transparent)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $img = [System.Drawing.Image]::FromFile($src)
  $g.DrawImage($img, 0, 0, 27, 27)
  $img.Dispose()
  # status badge with white ring
  $white = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
  $color = [System.Drawing.ColorTranslator]::FromHtml($dotColor)
  $brush = New-Object System.Drawing.SolidBrush($color)
  $g.FillEllipse($white, 18, 18, 14, 14)
  $g.FillEllipse($brush, 21, 21, 8, 8)
  $g.Dispose()
  $bmp.Save((Join-Path $build "tray-$name.png"), [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}

Make-Tray 'idle' '#70DDCD'
Make-Tray 'working' '#1C9BD6'
Make-Tray 'paused' '#8A9A9C'
Make-Tray 'attention' '#E08A00'
Write-Output 'icons generated'
