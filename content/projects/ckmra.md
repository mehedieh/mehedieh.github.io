---
problem: "Phone camera apps are crowded with modes, and they process every photo the same way. CKMRA is a camera that behaves more like a compact film camera: a quiet viewfinder, a few deliberate controls, and colour you choose before you press the shutter, at the full resolution of the sensor."
platform: "Android 10 (API 29) or newer"
---

## What it does

CKMRA is a minimal camera app for Android. The screen is a black viewfinder with a row of labelled controls underneath (lens, shutter speed, ISO, mode and preset) and one large shutter button. The look you pick is applied live in the viewfinder, and the saved photo matches what you saw.

## Colour that looks right

- **NATURAL**, the default: a gentle grade tuned to the traits people like in iPhone photos, with open shadow detail, soft highlights, slight warmth and richer colour that leaves skin tones alone
- **GR Street**, a contrasty street-photography look, and **Mono Noir** and **Mono Classic**, two black-and-white looks
- Each look is a 3D colour lookup table. The viewfinder applies it on the GPU, and the saved photo gets the same maths on the CPU, accurate to within half a level, so there are no surprises in the gallery

## Real photos, at full resolution

- Photos come from the camera's still pipeline rather than a screenshot of the preview, with high-quality noise reduction, sharpening, lens-shading and aberration correction, and optical stabilisation where the lens has it
- **Megapixel switch per lens**: 12MP by default (binned pixels: cleaner and faster), or the sensor's full **50MP** mode on phones that make it available to apps
- **RAW+JPG**: an Adobe DNG is saved next to the JPEG on lenses that support RAW
- Processing runs in strips across all CPU cores, so even a 50MP photo never needs two full copies in memory
- Each photo carries its EXIF data: ISO, shutter speed, aperture, 35mm-equivalent focal length, exposure compensation and the look used

## Shooting controls

- **Lens**: every rear camera the phone exposes, labelled by its 35mm-equivalent focal length
- **Mode P or M**: automatic exposure with EV compensation, or manual ISO and shutter speed
- Tap to focus and meter; long-press to return to auto focus; pinch to zoom
- Aspect ratios of 4:3, 3:2, 16:9 and 1:1, a rule-of-thirds grid with a horizon level, a self-timer and a torch
- Photos stay upright when you shoot in landscape

## Film-roll gallery

A built-in gallery shows your shots as a film roll. Each photo has an exposure strip underneath (focal length, ISO, shutter, aperture, EV and megapixels), and you can crop it (free, 1:1, 4:5 or 16:9), share it or delete it. Crops are cut from the original file at full resolution and keep the camera metadata.

## Private by design

CKMRA has **no network permission**, so it cannot go online. Photos are written to `Pictures/CKMRA` through Android's MediaStore, and nothing leaves your phone unless you share it.

## How it is built

- **Kotlin** with the **Camera2** API: lens discovery, manual exposure, metering regions and the full-resolution sensor mode on Android 12 and newer
- **OpenGL ES 2.0** for the live viewfinder: the camera feed is graded through the selected lookup table in a fragment shader
- A custom still pipeline: the camera's JPEG is decoded in strips with `BitmapRegionDecoder`, cropped, graded with fixed-point trilinear interpolation, rotated upright and saved with **ExifInterface**; RAW files are written with `DngCreator`
- Built into an APK by **GitHub Actions** on every push

## Status

CKMRA is in active development and has no public release yet.
