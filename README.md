# US Visa Photo Automator

A browser-based utility that automatically removes backgrounds, detects facial landmarks, crops, centers, and exports 600 DPI U.S. Visa 2x2" compliant photos and print sheets. Created by Gil.

## Features

- **In-Browser Background Removal**: Uses `@imgly/background-removal` (`isnet_fp16`) via WebGPU/WASM with automatic offline fallback.
- **Facial Landmark Auto-Crop & Leveling**: Uses `@mediapipe/tasks-vision` Face Landmarker to detect eyes, nose bridge, chin, eye slope, and hair top.
- **Interactive Blueprint Canvas**: Drag to pan, scroll to zoom toward cursor, Shift+scroll to tilt, and snap back to AI crop.
- **Live U.S. Visa Compliance Checks**: Real-time verification of head height (50–69%), eye level (56–69%), horizontal centering (±3.5%), and head tilt (±2.0°).
- **600 DPI Studio Export**: Generates Print Sheet 4x6 (6 photos), 4x8 (8 photos), 5x10 (8 photos), or Digital Single (2x2") JPEGs with cutting guides and 600 DPI JFIF metadata.

## Running Locally (Web / PWA)

```bash
npm install
npm run dev
```

The development server listens on `http://0.0.0.0:3000`.

## Exporting a Standalone Windows `.exe` on GitHub

This repository includes an automated GitHub Actions workflow (`.github/workflows/build-windows-exe.yml`) that builds a single clickable portable Windows executable (`US-Visa-Photo-Automator-Portable.exe`) with all AI models (`isnet_fp16`, ONNX Runtime WASM, MediaPipe WASM, and `face_landmarker.task`) bundled inside for 100% offline use from day one.

### Download from GitHub Actions
1. Push to `main` (or open the **Actions** tab → **Build Windows Offline EXE** → **Run workflow**).
2. Wait for the `windows-latest` job to finish.
3. Open the completed run and download the `US-Visa-Photo-Automator-Windows-Portable-x64` artifact zip containing `US-Visa-Photo-Automator-Portable.exe`.

### Publish a GitHub Release
Push a version tag (for example `v1.0.0`) to automatically attach `US-Visa-Photo-Automator-Portable.exe` to a GitHub Release:

```bash
git tag v1.0.0
git push origin v1.0.0
```

### Building the Portable `.exe` Locally on Windows

```bash
npm install
npm run build
npm run prepare-models --prefix desktop
npm install --prefix desktop
npm run pack:win-portable --prefix desktop
```

The portable executable will be created in `desktop/release/US-Visa-Photo-Automator-Portable.exe`.
