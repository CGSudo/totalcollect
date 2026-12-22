# TotalCollect After Effects Relink Script

`ae/relink.jsx` relinks footage and proxy paths inside collected `.aep` projects to their new TotalCollect locations.

## Job Input (`ae-relink.json`)

The script locates its job file in this order:
1. Environment variable `TOTALCOLLECT_JOB` (full path to the JSON file).
2. A file named `ae-relink.json` in the same folder as `relink.jsx`.
3. Interactive file-open dialog (`File.openDialog`).

Example `ae-relink.json`:
```json
{
  "jobs": [
    {
      "aep": "D:/Out/Insert/fx_Project.aep",
      "map": [
        {
          "oldPath": "E:/A/Footage/Gen/x.mp4",
          "newPath": "D:/Out/Insert/fx_Project (Footage)/x.mp4"
        },
        {
          "oldPath": "E:/A/Fills/Comp04/000000",
          "newPath": "D:/Out/Insert/fx_Project (Footage)/000000",
          "sequence": true,
          "firstFrame": "D:/Out/Insert/fx_Project (Footage)/000000/000000_00000.png"
        }
      ]
    }
  ],
  "result": "D:/Out/.totalcollect/ae-relink-result.json",
  "quitWhenDone": true
}
```

## Running Manually

### Option A: Inside After Effects UI
1. Open After Effects (ensure any open project is saved; if a project has unsaved changes, the script aborts without modifying anything).
2. Go to **File > Scripts > Run Script File...** and select `ae/relink.jsx`.
3. Select `ae-relink.json` when prompted (unless `ae-relink.json` is already placed next to `relink.jsx`).

### Option B: Command Line (Windows)
```powershell
$env:TOTALCOLLECT_JOB = "D:\Out\.totalcollect\ae-relink.json"
& "C:\Program Files\Adobe\Adobe After Effects 2025\Support Files\AfterFX.exe" -r "C:\Code\totalcollect\ae\relink.jsx"
```
If `TOTALCOLLECT_JOB` is set and `"quitWhenDone": true` is in the JSON, After Effects exits after writing the result JSON.
