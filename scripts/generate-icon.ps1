# Generates assets/icon.png (1024x1024), the source for `npx tauri icon`.
Add-Type -AssemblyName System.Drawing

$size = 1024
$bmp = New-Object System.Drawing.Bitmap $size, $size
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.Clear([System.Drawing.Color]::FromArgb(255, 10, 12, 16))

function New-RoundedRect([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = 2 * $r
    $path.AddArc($x, $y, $d, $d, 180, 90)
    $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
    $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
    $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
    $path.CloseFigure()
    return $path
}

# Panel
$panel = New-RoundedRect 112 112 800 800 170
$panelBrush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 20, 26, 36))
$g.FillPath($panelBrush, $panel)
$borderPen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(255, 49, 57, 73)), 18
$g.DrawPath($borderPen, $panel)

# Subtle subtitle lines
$linePen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(150, 152, 162, 179)), 26
$linePen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
$linePen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
$g.DrawLine($linePen, 292, 760, 732, 760)

# Play triangle
$accent = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 106, 164, 255))
$points = @(
    (New-Object System.Drawing.PointF 420, 300),
    (New-Object System.Drawing.PointF 420, 640),
    (New-Object System.Drawing.PointF 704, 470)
)
$g.FillPolygon($accent, $points)

$root = Split-Path -Parent $PSScriptRoot
$outDir = Join-Path $root "assets"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$outFile = Join-Path $outDir "icon.png"
$bmp.Save($outFile, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose()
$bmp.Dispose()
Write-Output "Icon written to $outFile"
