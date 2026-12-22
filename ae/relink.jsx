/*
 * Optional TotalCollect After Effects verification and repair (ExtendScript / ES3)
 * Compatible with After Effects 2025-2027.
 *
 * Locates ae-relink.json via:
 *   1. $.getenv("TOTALCOLLECT_JOB")
 *   2. ae-relink.json next to this script
 *   3. File.openDialog()
 */

(function () {
    // --- ES3 JSON Polyfill (subset: parse + stringify) ---
    if (typeof JSON === "undefined") {
        JSON = {};
    }
    if (typeof JSON.parse !== "function") {
        JSON.parse = function (text) {
            if (typeof text !== "string") {
                throw new Error("JSON.parse: expected string");
            }
            var cx = /[\u0000\u00ad\u0600-\u0604\u070f\u17b4\u17b5\u200c-\u200f\u2028-\u202f\u2060-\u206f\ufeff\ufff0-\uffff]/g;
            text = String(text);
            cx.lastIndex = 0;
            if (cx.test(text)) {
                text = text.replace(cx, function (a) {
                    return "\\u" + ("0000" + a.charCodeAt(0).toString(16)).slice(-4);
                });
            }
            if (/^[\],:{}\s]*$/.test(
                text.replace(/\\(?:["\\\/bfnrt]|u[0-9a-fA-F]{4})/g, "@")
                    .replace(/"[^"\\\n\r]*"|true|false|null|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?/g, "]")
                    .replace(/(?:^|:|,)(?:\s*\[)+/g, "")
            )) {
                return eval("(" + text + ")");
            }
            throw new SyntaxError("JSON.parse: invalid JSON");
        };
    }
    if (typeof JSON.stringify !== "function") {
        JSON.stringify = (function () {
            var escapable = /[\\\"\x00-\x1f\x7f-\x9f\u00ad\u0600-\u0604\u070f\u17b4\u17b5\u200c-\u200f\u2028-\u202f\u2060-\u206f\ufeff\ufff0-\uffff]/g;
            var meta = { "\b": "\\b", "\t": "\\t", "\n": "\\n", "\f": "\\f", "\r": "\\r", "\"": "\\\"", "\\": "\\\\" };
            function quote(str) {
                escapable.lastIndex = 0;
                return escapable.test(str)
                    ? "\"" + str.replace(escapable, function (a) {
                        var c = meta[a];
                        return typeof c === "string" ? c : "\\u" + ("0000" + a.charCodeAt(0).toString(16)).slice(-4);
                    }) + "\""
                    : "\"" + str + "\"";
            }
            function str(key, holder) {
                var value = holder[key];
                switch (typeof value) {
                    case "string":
                        return quote(value);
                    case "number":
                        return isFinite(value) ? String(value) : "null";
                    case "boolean":
                    case "null":
                        return String(value);
                    case "object":
                        if (!value) {
                            return "null";
                        }
                        var partial = [];
                        var i, k, v;
                        if (Object.prototype.toString.apply(value) === "[object Array]") {
                            for (i = 0; i < value.length; i += 1) {
                                partial[i] = str(i, value) || "null";
                            }
                            return "[" + partial.join(",") + "]";
                        }
                        for (k in value) {
                            if (Object.prototype.hasOwnProperty.call(value, k)) {
                                v = str(k, value);
                                if (v) {
                                    partial.push(quote(k) + ":" + v);
                                }
                            }
                        }
                        return "{" + partial.join(",") + "}";
                }
                return undefined;
            }
            return function (value) {
                return str("", { "": value });
            };
        })();
    }

    // --- Helpers ---
    var IS_WINDOWS = ($.os.indexOf("Windows") !== -1);

    function normalizePath(p) {
        if (!p) {
            return "";
        }
        var s = String(p).replace(/\\/g, "/");
        if (s.length > 1 && s.charAt(s.length - 1) === "/") {
            s = s.slice(0, -1);
        }
        return IS_WINDOWS ? s.toLowerCase() : s;
    }

    function readTextFile(file) {
        file.encoding = "UTF-8";
        if (!file.open("r")) {
            throw new Error("Cannot open file for reading: " + file.fsName);
        }
        var content = file.read();
        file.close();
        return content;
    }

    function writeResultFile(resultPath, payload) {
        if (!resultPath) {
            return;
        }
        var outFile = new File(resultPath);
        if (outFile.parent && !outFile.parent.exists) {
            outFile.parent.create();
        }
        outFile.encoding = "UTF-8";
        if (!outFile.open("w")) {
            throw new Error("Cannot open result file for writing: " + outFile.fsName);
        }
        outFile.write(JSON.stringify(payload));
        outFile.close();
    }

    function captureInterpretation(src) {
        var state = {};
        try { state.alphaMode = src.alphaMode; } catch (e1) {}
        try { state.premulColor = src.premulColor; } catch (e2) {}
        try { state.invertAlpha = src.invertAlpha; } catch (e3) {}
        try { state.conformFrameRate = src.conformFrameRate; } catch (e4) {}
        try { state.fieldSeparationType = src.fieldSeparationType; } catch (e5) {}
        try { state.highQualityFieldSeparation = src.highQualityFieldSeparation; } catch (e6) {}
        try { state.removePulldown = src.removePulldown; } catch (e7) {}
        try { state.loop = src.loop; } catch (e8) {}
        return state;
    }

    function restoreInterpretation(src, state) {
        if (!src || !state) {
            return;
        }
        try { if (typeof state.alphaMode !== "undefined") { src.alphaMode = state.alphaMode; } } catch (e1) {}
        try { if (typeof state.premulColor !== "undefined") { src.premulColor = state.premulColor; } } catch (e2) {}
        try { if (typeof state.invertAlpha !== "undefined") { src.invertAlpha = state.invertAlpha; } } catch (e3) {}
        try { if (typeof state.conformFrameRate !== "undefined") { src.conformFrameRate = state.conformFrameRate; } } catch (e4) {}
        try { if (typeof state.fieldSeparationType !== "undefined") { src.fieldSeparationType = state.fieldSeparationType; } } catch (e5) {}
        try { if (typeof state.highQualityFieldSeparation !== "undefined") { src.highQualityFieldSeparation = state.highQualityFieldSeparation; } } catch (e6) {}
        try { if (typeof state.removePulldown !== "undefined") { src.removePulldown = state.removePulldown; } } catch (e7) {}
        try { if (typeof state.loop !== "undefined") { src.loop = state.loop; } } catch (e8) {}
    }

    function buildLookupMap(entries) {
        var map = {};
        if (!entries) {
            return map;
        }
        for (var i = 0; i < entries.length; i++) {
            var entry = entries[i];
            if (entry && entry.oldPath) {
                map[normalizePath(entry.oldPath)] = entry;
            }
        }
        return map;
    }

    function getSourcePath(src) {
        if (!src) {
            return "";
        }
        try {
            if (src.file) {
                return src.file.fsName;
            }
        } catch (e1) {}
        try {
            if (src.missingFootagePath) {
                return src.missingFootagePath;
            }
        } catch (e2) {}
        return "";
    }

    // --- Locate Job File ---
    var envJob = $.getenv("TOTALCOLLECT_JOB");
    var launchedByEnv = (envJob !== null && envJob !== "");
    var jobFile = null;

    if (launchedByEnv) {
        jobFile = new File(envJob);
    } else {
        var scriptDir = new File($.fileName).parent;
        var siblingJob = new File(scriptDir.fsName + "/ae-relink.json");
        if (siblingJob.exists) {
            jobFile = siblingJob;
        } else {
            jobFile = File.openDialog("Select TotalCollect ae-relink.json", "*.json");
        }
    }

    if (!jobFile || !jobFile.exists) {
        return;
    }

    var config;
    try {
        config = JSON.parse(readTextFile(jobFile));
    } catch (parseErr) {
        return;
    }

    var runStart = new Date().getTime();
    var resultPayload = {
        aeVersion: app.version,
        aborted: false,
        error: null,
        durationMs: 0,
        jobs: []
    };

    var prevProjectFile = (app.project && app.project.file) ? app.project.file : null;

    app.beginSuppressDialogs();
    try {
        // Never lose unsaved work
        if (app.project && app.project.dirty) {
            resultPayload.aborted = true;
            resultPayload.error = "Active After Effects project has unsaved changes; aborting without saving or closing.";
            resultPayload.durationMs = new Date().getTime() - runStart;
            writeResultFile(config.result, resultPayload);
            return;
        }

        var jobs = config.jobs || [];
        for (var j = 0; j < jobs.length; j++) {
            var job = jobs[j];
            var jobStart = new Date().getTime();
            var jobResult = {
                aep: job.aep,
                relinked: 0,
                unmatched: [],
                errors: [],
                durationMs: 0
            };

            try {
                var aepFile = new File(job.aep);
                if (!aepFile.exists) {
                    throw new Error("Project file not found: " + job.aep);
                }

                app.open(aepFile);
                var entries = job.map || [];
                var lookup = buildLookupMap(entries);
                var expected = {};
                for (var m = 0; m < entries.length; m++) {
                    expected[normalizePath(entries[m].newPath)] = true;
                    if (entries[m].firstFrame) {
                        expected[normalizePath(entries[m].firstFrame)] = true;
                    }
                }
                var items = app.project.items;

                for (var i = 1; i <= items.length; i++) {
                    var item = items[i];
                    if (!(item instanceof FootageItem)) {
                        continue;
                    }

                    // Main source
                    try {
                        if (item.mainSource && (item.mainSource instanceof FileSource)) {
                            var mainPath = getSourcePath(item.mainSource);
                            var mainKey = normalizePath(mainPath);
                            var entry = mainKey ? lookup[mainKey] : null;

                            if (config.verifyOnly) {
                                if (mainPath && !expected[mainKey]) {
                                    jobResult.unmatched.push(mainPath);
                                }
                            } else if (entry) {
                                var interp = captureInterpretation(item.mainSource);
                                if (entry.sequence) {
                                    var seqFile = new File(entry.firstFrame || entry.newPath);
                                    item.replaceWithSequence(seqFile, false);
                                } else {
                                    item.replace(new File(entry.newPath));
                                }
                                restoreInterpretation(item.mainSource, interp);
                                jobResult.relinked++;
                            } else if (mainPath) {
                                jobResult.unmatched.push(mainPath);
                            }
                        }
                    } catch (mainErr) {
                        jobResult.errors.push("Item [" + item.name + "] mainSource: " + mainErr.toString());
                    }

                    // Proxy source
                    try {
                        if (item.proxySource && (item.proxySource instanceof FileSource)) {
                            var proxyPath = getSourcePath(item.proxySource);
                            var proxyKey = normalizePath(proxyPath);
                            var proxyEntry = proxyKey ? lookup[proxyKey] : null;

                            if (config.verifyOnly) {
                                if (proxyPath && !expected[proxyKey]) {
                                    jobResult.unmatched.push(proxyPath);
                                }
                            } else if (proxyEntry) {
                                if (proxyEntry.sequence) {
                                    var proxySeqFile = new File(proxyEntry.firstFrame || proxyEntry.newPath);
                                    item.setProxyWithSequence(proxySeqFile, false);
                                } else {
                                    item.setProxy(new File(proxyEntry.newPath));
                                }
                                jobResult.relinked++;
                            } else if (proxyPath) {
                                jobResult.unmatched.push(proxyPath);
                            }
                        }
                    } catch (proxyErr) {
                        jobResult.errors.push("Item [" + item.name + "] proxySource: " + proxyErr.toString());
                    }
                }

                if (!config.verifyOnly) {
                    app.project.save();
                }
                app.project.close(CloseOptions.DO_NOT_SAVE_CHANGES);
            } catch (jobErr) {
                jobResult.errors.push("Job error: " + jobErr.toString());
                try {
                    if (app.project) {
                        app.project.close(CloseOptions.DO_NOT_SAVE_CHANGES);
                    }
                } catch (closeErr) {}
            }

            jobResult.durationMs = new Date().getTime() - jobStart;
            resultPayload.jobs.push(jobResult);
        }

        resultPayload.durationMs = new Date().getTime() - runStart;
        writeResultFile(config.result, resultPayload);

        if (launchedByEnv && config.quitWhenDone === true) {
            app.quit();
        } else if (prevProjectFile && prevProjectFile.exists) {
            app.open(prevProjectFile);
        }
    } finally {
        app.endSuppressDialogs(false);
    }
})();
