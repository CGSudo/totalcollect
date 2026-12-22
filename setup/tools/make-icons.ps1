# Makes every bitmap from brand\logo\png\1-cradle.png: the Setup icon and the panel's icons and header logo.
# Run it only when the logo changes; the results are kept in the repo.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$setup = Split-Path $PSScriptRoot
$root = Split-Path $setup
$source = [Drawing.Bitmap]::FromFile((Join-Path $root 'brand\logo\png\1-cradle.png'))
# The mark fills x and y 62-450 of the 512 artwork; this crop leaves a thin even margin so small icons stay readable.
$unit = $source.Width / 512
$crop = [Drawing.RectangleF]::new(50 * $unit, 50 * $unit, 412 * $unit, 412 * $unit)

function Get-Png([int]$size) {
    $bitmap = [Drawing.Bitmap]::new($size, $size, [Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [Drawing.Graphics]::FromImage($bitmap)
    $g.InterpolationMode = 'HighQualityBicubic'; $g.PixelOffsetMode = 'HighQuality'; $g.CompositingQuality = 'HighQuality'
    $g.DrawImage($source, [Drawing.RectangleF]::new(0, 0, $size, $size), $crop, 'Pixel')
    $g.Dispose()
    $stream = [IO.MemoryStream]::new()
    $bitmap.Save($stream, [Drawing.Imaging.ImageFormat]::Png)
    $bitmap.Dispose()
    , $stream.ToArray()
}

$plugin = Join-Path $root 'plugin'
# Adobe looks for name@1x.png and name@2x.png when the manifest says name.png.
foreach ($icon in @(@('icon', 24), @('panel', 23))) {
    [IO.File]::WriteAllBytes((Join-Path $plugin ($icon[0] + '@1x.png')), (Get-Png $icon[1]))
    [IO.File]::WriteAllBytes((Join-Path $plugin ($icon[0] + '@2x.png')), (Get-Png ($icon[1] * 2)))
}
[IO.File]::WriteAllBytes((Join-Path $plugin 'logo.png'), (Get-Png 96))

$sizes = 16, 20, 24, 32, 40, 48, 64, 96, 128, 256
$images = @(foreach ($size in $sizes) { , (Get-Png $size) })
$out = [IO.MemoryStream]::new()
$w = [IO.BinaryWriter]::new($out)
$w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
    $edge = [byte]($sizes[$i] % 256)
    $w.Write($edge); $w.Write($edge); $w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]32)
    $w.Write([uint32]$images[$i].Length); $w.Write([uint32]$offset)
    $offset += $images[$i].Length
}
foreach ($image in $images) { $w.Write([byte[]]$image) }
[IO.File]::WriteAllBytes((Join-Path $setup 'icon.ico'), $out.ToArray())
$source.Dispose()
Write-Host "icon.ico $($out.Length) bytes"
