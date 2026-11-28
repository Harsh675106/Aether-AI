# Builds icons/source/icon-source.png (1024x1024, transparent outside the
# emblem) from icons/source/logo.png. Regenerate the app icon set with:
#   powershell -ExecutionPolicy Bypass -File src-tauri/icons/source/make-icon-source.ps1
#   npx tauri icon src-tauri/icons/source/icon-source.png
Add-Type -AssemblyName System.Drawing

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$source = [System.Drawing.Image]::FromFile((Join-Path $here 'logo.png'))
try {
    # The emblem is a circle centred slightly above the middle of the artwork.
    $centerX = $source.Width / 2
    $centerY = $source.Height * 0.485
    $radius = $source.Height * 0.385
    $size = 1024

    $bitmap = New-Object System.Drawing.Bitmap $size, $size, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $graphics.Clear([System.Drawing.Color]::Transparent)

    $clip = New-Object System.Drawing.Drawing2D.GraphicsPath
    $clip.AddEllipse(0, 0, $size, $size)
    $graphics.SetClip($clip)

    $sourceRect = New-Object System.Drawing.RectangleF ($centerX - $radius), ($centerY - $radius), (2 * $radius), (2 * $radius)
    $targetRect = New-Object System.Drawing.RectangleF 0, 0, $size, $size
    $graphics.DrawImage($source, $targetRect, $sourceRect, [System.Drawing.GraphicsUnit]::Pixel)

    $out = Join-Path $here 'icon-source.png'
    $bitmap.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
    "created $out"
}
finally {
    if ($graphics) { $graphics.Dispose() }
    if ($bitmap) { $bitmap.Dispose() }
    $source.Dispose()
}
