#include "server.h"
#include "encode.h"
#include "openai.h"
#include "voices.h"
#include "ws.h"
#include "llm_proxy.h"
#include "ws_api.h"

#include "breeze/audio.h"
#include "breeze/generation.h"
#include "breeze/model.h"
#include "breeze/scheduler.h"
#include "breeze/voice.h"

#include "httplib.h"
#include "breeze_webui_assets.h"

#ifdef _WIN32
#include <windows.h> // after httplib, it pulls in winsock2 first
#else
#include <sys/wait.h>
#endif

#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace breeze {

static std::string mmss(double s) {
    if (!(s >= 0) || s > 86399) s = 0;
    char buf[16];
    snprintf(buf, sizeof buf, "%02d:%02d", (int) s / 60, (int) s % 60);
    return buf;
}

static std::string bar(double frac, int width) {
    static const char * part[] = { " ", "\u258f", "\u258e", "\u258d", "\u258c", "\u258b", "\u258a", "\u2589" };
    if (!(frac > 0)) frac = 0;
    if (frac > 1) frac = 1;
    const double filled = frac * width;
    const int full = (int) filled;
    std::string s;
    for (int i = 0; i < full; i++) s += "\u2588";
    if (full < width) {
        s += part[(int) ((filled - full) * 8)];
        for (int i = full + 1; i < width; i++) s += " ";
    }
    return s;
}

static std::string json_quote(const std::string & s) {
    std::string o = "\"";
    for (const char c : s) {
        if (c == '"' || c == '\\') o += '\\';
        if ((unsigned char) c >= 0x20) o += c;
    }
    return o + "\"";
}

// an origin thats not on the allowlist gets an empty string, so no header goes out
static std::string cors_origin(const std::string & allowed, const httplib::Request & req) {
    if (allowed == "*") return "*";
    const std::string origin = req.get_header_value("Origin");
    if (origin.empty()) return "";
    size_t start = 0;
    while (start <= allowed.size()) {
        size_t end = allowed.find(',', start);
        if (end == std::string::npos) end = allowed.size();
        if (allowed.compare(start, end - start, origin) == 0) return origin;
        start = end + 1;
    }
    return "";
}

// gives the slot back when the response is finished, the stream outlives the handler
struct SlotHold {
    GenScheduler & sched;
    int n;
    SlotHold(GenScheduler & s, int count) : sched(s), n(count) {}
    ~SlotHold() { sched.release(n); }
};

// takes n slots or answers for it: 409 while they are all in use, 503 when the model was off
// the gpu and would not load back (another process holding the memory, usually). the code in the
// body tells a caller which of the two is worth retrying
static bool take_or_fail(GenScheduler & sched, int n, httplib::Response & res) {
    const GenScheduler::Take took = sched.take(n);
    if (took == GenScheduler::Take::ok) return true;
    const bool busy = took == GenScheduler::Take::busy;
    res.status = busy ? 409 : 503;
    res.set_content(api_error_body(busy ? "busy" : "model_unavailable",
                                   busy ? "every generation slot is taken" : "the model could not be loaded"),
                    "application/json");
    return false;
}

// audio seconds generated and wall seconds spent, over every generation this process has done
struct RtfStats {
    std::mutex mu;
    double audio = 0, wall = 0;

    void add(double secs, double wall_secs) {
        std::lock_guard<std::mutex> lock(mu);
        audio += secs;
        wall += wall_secs;
    }
    double avg() {
        std::lock_guard<std::mutex> lock(mu);
        return wall > 0 ? audio / wall : 0;
    }
};

// the type most of the weights carry, which is what breeze-quantize wrote and the file is named after
static std::string model_quant(const BreezeModel & m) {
    std::map<std::string, int> count;
    for (const auto & it : m.gg.tensors) count[ggml_type_name(it.second->type)]++;
    std::string best;
    int n = 0;
    for (const auto & kv : count)
        if (kv.second > n) {
            n = kv.second;
            best = kv.first;
        }
    return best;
}

// writes a designed voice under a name, so later requests can pass it as voice_id and keep the
// same voice without carrying an instruction or a seed around
static void save_designed_voice(VoiceStore & store, const std::string & dir, const std::string & name,
                                ChunkRef && ref, const BreezeModel & model, int sr) {
    Voice out;
    out.name = name;
    out.text = ref.text;
    out.codes = std::move(ref.codes);
    out.frames = ref.n_frames;
    out.n_codebooks = model.cfg.num_codebooks;
    out.sample_rate = sr;
    if (!save_voice(dir + "/" + name + ".breeze", out)) {
        fprintf(stderr, "could not write the voice file %s\n", name.c_str());
        fflush(stderr);
        return;
    }
    CachedVoice v;
    v.codes = std::move(out.codes);
    v.frames = out.frames;
    v.text = out.text;
    v.saved = true;
    store.put(name, std::move(v));
    printf("voice %s saved, %d frames\n", name.c_str(), out.frames);
    fflush(stdout);
}

// one generation with the console progress bar, emit gets each decoded chunk and false stops it.
// stats collects the real time factor total, first_ref the codes the first piece was anchored on
static void run_generation(BreezeModel & model, MimiCodec & codec, GenScheduler & sched, const GenRequest & g, int sr,
                           bool verbose, const AudioCallback & emit, RtfStats * stats = nullptr,
                           ChunkRef * first_ref = nullptr) {
    GenTimings tm;
    const auto t0 = std::chrono::steady_clock::now();
    const auto elapsed = [&] {
        return std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
    };
    // the model decides when to stop, so the total is only ever an estimate
    const double est = estimate_seconds(g.text);
    size_t total = 0;
    try {
        generate(model, codec, g, [&](const float * s, int n) {
            if (!emit(s, n)) return false;
            total += (size_t) n;
            const double secs = (double) total / sr, wall = elapsed();
            const double rate = wall > 0 ? secs / wall : 0;
            const double frac = est > 0 ? secs / est : 0;
            const double eta = rate > 0 ? (est > secs ? (est - secs) / rate : 0) : 0;
            // bars from several streams would just write over each other
            if (sched.parallel() > 1) return true;
            printf("\r%3.0f%%|%s| %.1f/%.1fs [%s<%s, %.1f fps, %.2fx]  ",
                   (frac < 1 ? frac : 1) * 100, bar(frac, 24).c_str(), secs, est,
                   mmss(wall).c_str(), mmss(eta).c_str(), secs * 12.5 / wall, rate);
            fflush(stdout);
            return true;
        }, &tm, &sched, first_ref);
    } catch (const std::exception & e) {
        fprintf(stderr, "\ngeneration error: %s\n", e.what());
    }
    const double secs = (double) total / sr, wall = elapsed();
    if (stats) stats->add(secs, wall);
    printf("\r100%%|%s| %.1fs, est %.1fs [%s, %.1f fps, %.2fx]        \n",
           bar(1, 24).c_str(), secs, est, mmss(wall).c_str(),
           wall > 0 ? secs * 12.5 / wall : 0.0, wall > 0 ? secs / wall : 0.0);
    printf("     %d frames in %d flushes, first audio %.0f ms\n",
           tm.frames, tm.flushes, tm.first_audio);
    if (verbose && tm.frames > 0) {
        printf("     ref %.0f  prompt %.0f  prefill %.0f ms | per frame: backbone %.2f"
               "  depth %.2f  vocoder %.2f ms\n",
               tm.encode_ref, tm.prompt, tm.prefill, tm.backbone / tm.frames,
               tm.depth / tm.frames, tm.vocoder / tm.frames);
    }
    fflush(stdout);
}

// one generation run through an encoder into the sink, with the slot held for as long as it goes.
// sse wraps the bytes as openai speech events, first_ref comes back with the codes a voice design
// was anchored on, which is what a save_voice request stores
static void stream_encoded(BreezeModel & model, MimiCodec & codec, GenScheduler & sched, const GenRequest & g,
                           int sr, bool verbose, AudioEncoder & enc, bool sse, httplib::DataSink & sink,
                           RtfStats * stats, ChunkRef * first_ref) {
    std::string buf;
    const auto flush = [&] {
        if (buf.empty()) return true;
        const std::string out = sse ? sse_audio_delta(buf) : buf;
        buf.clear();
        return sink.write(out.data(), out.size());
    };
    enc.begin(buf);
    if (!flush()) return;
    bool alive = true;
    run_generation(model, codec, sched, g, sr, verbose,
                   [&](const float * s, int n) {
                       enc.write(s, n, buf);
                       return alive = flush();
                   },
                   stats, first_ref);
    if (alive) {
        enc.finish(buf);
        if (flush() && sse) {
            const std::string done = sse_audio_done();
            sink.write(done.data(), done.size());
        }
    }
}

// gives whatever manages the gpu a chance to make room first. it only advises: a failing
// command is reported and the load goes ahead anyway, the load itself has the last word
static void before_load(const ServerOptions & opts) {
    if (opts.before_load.empty()) return;
    printf("before load: %s\n", opts.before_load.c_str());
    fflush(stdout);
    int rc = std::system(opts.before_load.c_str());
#ifndef _WIN32
    // system hands back a wait status there, not the exit code
    if (rc != -1) rc = WIFEXITED(rc) ? WEXITSTATUS(rc) : 128 + WTERMSIG(rc);
#endif
    if (rc != 0) fprintf(stderr, "before load command exited with %d, loading anyway\n", rc);
}

int run_server(const ServerOptions & opts) {
#ifdef _WIN32
    SetConsoleOutputCP(CP_UTF8); // otherwise the bar glyphs and any chinese text come out as mojibake
#endif
    BreezeModel model;
    before_load(opts);
    printf("loading %s ...\n", opts.model.c_str());
    if (!model.load(opts.model, opts.use_gpu, opts.te_cpu)) {
        fprintf(stderr, "failed to load model\n");
        return 1;
    }
    printf("backend: %s, sample rate: %d\n", model.backend.name(), model.cfg.sample_rate);
    // read while the weights are still up, the health route also answers them after an unload
    const std::string quant = model_quant(model);
    MimiCodec codec;
    codec.init(model);
    GenScheduler sched;
    sched.start(model, opts.parallel);

    // nothing else is on the gpu yet at startup, and on a reload every slot is free, so the
    // inline warm up races nothing
    const auto warm = [&] {
        if (!opts.warmup) return;
        printf("warming up ...\n");
        fflush(stdout);
        const auto tw = std::chrono::steady_clock::now();
        GenRequest base;
        base.chunk_first = opts.chunk_first;
        base.chunk_max = opts.chunk_max;
        try {
            warm_up(model, codec, base);
            sched.warm_up(GenRequest());
            printf("warmed up in %.1f s\n", std::chrono::duration<double>(std::chrono::steady_clock::now() - tw).count());
        } catch (const std::exception & e) {
            fprintf(stderr, "warm up failed: %s\n", e.what());
        }
    };

    // the model, codec and scheduler objects stay put across an unload, only what they hold on
    // the gpu goes, so every reference the routes and sessions keep stays valid. the config was
    // read at startup and does not change between loads of the same file
    sched.set_residency(
        [&] {
            before_load(opts);
            printf("loading %s ...\n", opts.model.c_str());
            fflush(stdout);
            const auto t0 = std::chrono::steady_clock::now();
            if (!model.load(opts.model, opts.use_gpu, opts.te_cpu)) {
                fprintf(stderr, "failed to load model\n");
                model.free();
                model = BreezeModel();
                return false;
            }
            codec.init(model);
            warm();
            printf("loaded in %.1f s\n", std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count());
            fflush(stdout);
            return true;
        },
        [&] {
            model.free();
            model = BreezeModel();
            printf("model unloaded, gpu memory released\n");
            fflush(stdout);
        });

    if (opts.lazy) {
        sched.unload();
        printf("model off the gpu until the first request\n");
    } else {
        warm();
    }
    if (opts.parallel > 1) printf("up to %d streams at once\n", opts.parallel);

    // gives the gpu back after a quiet spell, the next request loads it again
    std::mutex idle_mu;
    std::condition_variable idle_cv;
    bool idle_stop = false;
    std::thread idle_thread;
    if (opts.idle_unload > 0) {
        idle_thread = std::thread([&] {
            const auto tick = std::chrono::seconds(opts.idle_unload < 5 ? 1 : 5);
            std::unique_lock<std::mutex> lock(idle_mu);
            while (!idle_cv.wait_for(lock, tick, [&] { return idle_stop; })) {
                if (sched.resident() && sched.idle_seconds() >= opts.idle_unload && sched.unload())
                    printf("idle for %d s\n", opts.idle_unload);
            }
        });
        printf("unloads after %d s idle\n", opts.idle_unload);
    }
    const auto stop_idle = [&] {
        if (!idle_thread.joinable()) return;
        {
            std::lock_guard<std::mutex> lock(idle_mu);
            idle_stop = true;
        }
        idle_cv.notify_all();
        idle_thread.join();
    };

    httplib::Server svr;
    const int sr = model.cfg.sample_rate;

    RtfStats stats;

    VoiceStore store;
    store.load_dir(opts.voices_dir, model.cfg.num_codebooks);
    store.add_routes(svr, model, codec, sched, opts.voices_dir);

    WsServer ws;
    const int ws_port = opts.ws_port == 0 ? opts.port + 1 : opts.ws_port;
    if (ws_port > 0) {
        const bool up = ws.start(opts.host, ws_port, [&](WsConn & c) {
            ws_connection(c, model, codec, store, sched, opts.chunk_first, opts.chunk_max, opts.split_chars);
        }, opts.api_key);
        if (up) printf("websocket on ws://%s:%d\n", opts.host.c_str(), ws_port);
        else fprintf(stderr, "could not open the websocket port %d\n", ws_port);
    }

    svr.Get("/health", [&](const httplib::Request &, httplib::Response & res) {
        char rtf[16];
        snprintf(rtf, sizeof rtf, "%.2f", stats.avg());
        res.set_content("{\"status\":\"ok\",\"sample_rate\":" + std::to_string(sr) +
                        ",\"ws_port\":" + std::to_string(ws_port > 0 ? ws_port : 0) +
                        ",\"loaded\":" + (sched.resident() ? "true" : "false") +
                        ",\"busy\":" + (sched.slots_in_use() > 0 ? "true" : "false") +
                        ",\"slots_in_use\":" + std::to_string(sched.slots_in_use()) +
                        ",\"slots_total\":" + std::to_string(sched.parallel()) +
                        ",\"quant\":\"" + quant + "\"" +
                        ",\"rtf_avg\":" + std::string(rtf) +
                        ",\"idle_seconds\":" + std::to_string((long long) sched.idle_seconds()) + "}",
                        "application/json");
    });

    // frees the gpu without stopping the server, the next request that needs the model loads it
    svr.Post("/v1/unload", [&](const httplib::Request &, httplib::Response & res) {
        if (!sched.unload()) {
            res.status = 409;
            res.set_content(api_error_body("busy", "something is generating, unload when it finishes"),
                            "application/json");
            return;
        }
        res.set_content("{\"loaded\":false}", "application/json");
    });

    // loads ahead of the first request so it does not pay for it
    svr.Post("/v1/load", [&](const httplib::Request &, httplib::Response & res) {
        if (!sched.load()) {
            res.status = 503;
            res.set_content(api_error_body("model_unavailable", "the model could not be loaded"),
                            "application/json");
            return;
        }
        res.set_content("{\"loaded\":true}", "application/json");
    });

    // openai clients post json to the same path, the form fields keep the native behaviour
    const auto speak_openai = [&](const httplib::Request & req, httplib::Response & res) {
        OpenAiSpeech o;
        int status = 200;
        const std::string err = parse_openai_speech(req.body, store, opts.split_chars, o, status);
        if (!err.empty()) {
            res.status = status;
            res.set_content(openai_error(err), "application/json");
            return;
        }
        if (!o.save_voice.empty()) {
            if (!valid_voice_name(o.save_voice)) {
                res.status = 400;
                res.set_content(openai_error("save_voice can only use letters, digits, dash and underscore"),
                                "application/json");
                return;
            }
            if (!o.g.ref_audio.empty() || !o.g.ref_codes.empty()) {
                res.status = 400;
                res.set_content(openai_error("save_voice applies to a voice design, leave voice out"),
                                "application/json");
                return;
            }
        }
        const int cost = sched.cost(o.g.cfg_scale);
        const GenScheduler::Take took = sched.take(cost);
        if (took != GenScheduler::Take::ok) {
            const bool busy = took == GenScheduler::Take::busy;
            res.status = busy ? 409 : 503;
            res.set_content(openai_error(busy ? "busy, every generation slot is taken" : "the model could not be loaded",
                                         "server_error"),
                            "application/json");
            return;
        }
        auto slot = std::make_shared<SlotHold>(sched, cost);
        o.g.chunk_first = opts.chunk_first;
        o.g.chunk_max = opts.chunk_max;
        std::string sent, ctype;
        std::shared_ptr<AudioEncoder> enc = make_encoder(o.format, sr, sent, ctype);

        res.set_header("X-Sample-Rate", std::to_string(enc->sample_rate(sr)));
        res.set_header("X-Channels", "1");
        res.set_header("X-Sample-Format", sent == "mp3" ? "mp3" : "s16le");
        res.set_header("Cache-Control", "no-store");
        if (o.sse) ctype = "text/event-stream";

        const char * mode = o.g.ref_frames > 0 ? (o.g.instruction != GenRequest().instruction ? "direction" : "clone")
                                               : "design";
        printf("gen  %s, %d chars, cfg %.1f, seed %d, openai %s%s%s%s\n", mode, (int) o.g.text.size(),
               o.g.cfg_scale, o.g.seed, sent.c_str(), sent != o.format ? " for " : "",
               sent != o.format ? o.format.c_str() : "", o.save_voice.empty() ? "" : ", saving voice");
        fflush(stdout);

        res.set_chunked_content_provider(
            ctype, [&model, &codec, &sched, &store, &opts, &stats, g = o.g, sse = o.sse, enc, slot, sr,
                    verbose = opts.verbose, save_name = o.save_voice](size_t, httplib::DataSink & sink) {
                ChunkRef ref;
                stream_encoded(model, codec, sched, g, sr, verbose, *enc, sse, sink, &stats, &ref);
                if (!save_name.empty() && !ref.codes.empty())
                    save_designed_voice(store, opts.voices_dir, save_name, std::move(ref), model, sr);
                sink.done();
                return true;
            });
    };

    svr.Post("/v1/audio/speech", [&](const httplib::Request & req, httplib::Response & res) {
        if (req.get_header_value("Content-Type").find("json") != std::string::npos) {
            speak_openai(req, res);
            return;
        }
        const int cost = sched.cost((float) atof(field(req, "cfg_scale", "1.0").c_str()));
        if (!take_or_fail(sched, cost, res)) return;
        auto slot = std::make_shared<SlotHold>(sched, cost);
        GenRequest g;
        g.text = field(req, "text", "");
        g.instruction = field(req, "instruction", "Speak clearly and naturally.");
        g.ref_text = field(req, "ref_text", "");
        g.cfg_scale = (float) atof(field(req, "cfg_scale", "1.0").c_str());
        g.seed = atoi(field(req, "seed", "42").c_str());
        g.temperature = (float) atof(field(req, "temperature", "0").c_str());
        g.top_k = atoi(field(req, "top_k", "0").c_str());
        g.top_p = (float) atof(field(req, "top_p", "0").c_str());
        g.repetition_penalty = (float) atof(field(req, "repetition_penalty", "0").c_str());
        g.max_new_tokens = atoi(field(req, "max_new_tokens", "0").c_str());
        g.split_chars = atoi(field(req, "split_chars", std::to_string(opts.split_chars)).c_str());
        g.chunk_first = opts.chunk_first;
        g.chunk_max = opts.chunk_max;
        if (req.has_file("ref_audio")) {
            const auto & f = req.get_file_value("ref_audio");
            if (!f.content.empty() && !g.ref_text.empty()) {
                // a raw upload joins the same hash cache an unnamed POST /v1/voices entry
                // does: identical clip and transcript reuse the codes instead of re-running
                // the codec (which is most of the pre-audio wait), and identical seeds give
                // byte identical audio either way
                const std::string key = voice_key(f.content, g.ref_text);
                if (!store.take(key, g.ref_codes, g.ref_frames, g.ref_text)) {
                    std::vector<float> pcm;
                    if (read_wav_buffer((const uint8_t *) f.content.data(), f.content.size(), sr, pcm) && !pcm.empty()) {
                        CachedVoice v;
                        v.text = g.ref_text;
                        const auto t0 = std::chrono::steady_clock::now();
                        sched.exec([&] { v.codes = codec.encode(pcm, v.frames); });
                        v.encode_ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
                        printf("ref %s: encoded %d frames in %.0f ms\n", key.c_str(), v.frames, v.encode_ms);
                        fflush(stdout);
                        g.ref_codes = v.codes;
                        g.ref_frames = v.frames;
                        store.put(key, std::move(v));
                    }
                } else {
                    printf("ref %s: cache hit, %d frames, encode skipped\n", key.c_str(), g.ref_frames);
                    fflush(stdout);
                }
            } else if (!f.content.empty()) {
                read_wav_buffer((const uint8_t *) f.content.data(), f.content.size(), sr, g.ref_audio);
            }
            // without this a bad clip quietly turns a clone into voice design
            if (!f.content.empty() && g.ref_codes.empty() && g.ref_audio.empty()) {
                api_fail(res, 400, "invalid_request", "could not read ref_audio");
                return;
            }
        }
        const std::string vid = field(req, "voice_id", "");
        if (!vid.empty() && !store.take(vid, g.ref_codes, g.ref_frames, g.ref_text)) {
            api_fail(res, 404, "voice_not_found", "unknown voice_id");
            return;
        }
        if (g.text.empty()) {
            api_fail(res, 400, "invalid_request", "text is required");
            return;
        }

        // response_format wraps the stream as a playable file, pcm keeps the raw bytes
        const std::string format = field(req, "response_format", "pcm");
        bool known = false;
        for (const char * f : { "pcm", "wav", "mp3" }) known = known || format == f;
        if (!known) {
            api_fail(res, 400, "invalid_request", "response_format must be one of pcm, wav or mp3");
            return;
        }
        std::string sent, ctype;
        std::shared_ptr<AudioEncoder> enc = make_encoder(format, sr, sent, ctype);

        // saving a design under a name, so later requests reuse it by voice_id
        const std::string save_name = field(req, "save_voice", "");
        if (!save_name.empty()) {
            if (!valid_voice_name(save_name)) {
                api_fail(res, 400, "invalid_request", "save_voice can only use letters, digits, dash and underscore");
                return;
            }
            if (!g.ref_audio.empty() || !g.ref_codes.empty()) {
                api_fail(res, 400, "invalid_request",
                         "save_voice applies to a voice design, drop ref_audio and voice_id");
                return;
            }
        }

        res.set_header("X-Sample-Rate", std::to_string(enc->sample_rate(sr)));
        res.set_header("X-Channels", "1");
        res.set_header("X-Sample-Format", sent == "mp3" ? "mp3" : "s16le");
        res.set_header("Cache-Control", "no-store");

        const bool sent_ins = req.has_file("instruction") || req.has_param("instruction");
        const bool has_ref = !g.ref_audio.empty() || !g.ref_codes.empty();
        const char * mode = has_ref ? (sent_ins ? "direction" : "clone") : "design";
        printf("gen  %s, %d chars, cfg %.1f, seed %d, %s%s\n", mode, (int) g.text.size(), g.cfg_scale, g.seed,
               sent.c_str(), save_name.empty() ? "" : ", saving voice");
        fflush(stdout);

        res.set_chunked_content_provider(
            ctype, [&model, &codec, &sched, &store, &opts, &stats, g, slot, sr, verbose = opts.verbose, enc,
                    save_name](size_t, httplib::DataSink & sink) {
                ChunkRef ref;
                stream_encoded(model, codec, sched, g, sr, verbose, *enc, false, sink, &stats, &ref);
                if (!save_name.empty() && !ref.codes.empty())
                    save_designed_voice(store, opts.voices_dir, save_name, std::move(ref), model, sr);
                sink.done();
                return true;
            });
    });

    svr.Post("/v1/audio/convert", [&](const httplib::Request & req, httplib::Response & res) {
        // this one runs for a while and doesnt share a batch, so it needs the whole gpu
        if (!take_or_fail(sched, sched.parallel(), res)) return;
        struct AllSlots {
            GenScheduler & s;
            ~AllSlots() { s.release(s.parallel()); }
        } all_slots{sched};
        std::vector<float> src, ref;
        const auto load = [&](const char * name, std::vector<float> & out) {
            if (!req.has_file(name)) return false;
            const auto & f = req.get_file_value(name);
            return !f.content.empty() &&
                   read_wav_buffer((const uint8_t *) f.content.data(), f.content.size(), sr, out);
        };
        if (!load("source", src)) {
            api_fail(res, 400, "invalid_request", "a source wav file is required");
            return;
        }
        std::string ref_text = field(req, "ref_text", "");
        std::vector<int> vcodes;
        int vframes = 0;
        const std::string vid = field(req, "voice_id", "");
        if (!vid.empty()) {
            if (!store.take(vid, vcodes, vframes, ref_text)) {
                api_fail(res, 404, "voice_not_found", "unknown voice_id");
                return;
            }
        } else if (!load("ref_audio", ref)) {
            api_fail(res, 400, "invalid_request", "ref_audio or voice_id is required");
            return;
        }
        if (ref_text.empty()) {
            api_fail(res, 400, "invalid_request", "ref_text is required");
            return;
        }

        printf("conv %.2f s source, %s\n", (double) src.size() / sr,
               vframes > 0 ? "cached reference" : "uploaded reference");
        fflush(stdout);
        try {
            ConvertOptions copt;
            copt.src_text = field(req, "text", "");
            copt.temperature = (float) atof(field(req, "temperature", "0.3").c_str());
            copt.top_k = atoi(field(req, "top_k", "1").c_str());
            copt.cfg_scale = (float) atof(field(req, "cfg_scale", "1.0").c_str());
            copt.keep_acoustic = atoi(field(req, "keep_acoustic", "0").c_str());
            copt.seed = atoi(field(req, "seed", "42").c_str());
            copt.ref_codes = vcodes;
            copt.ref_frames = vframes;
            const auto t0 = std::chrono::steady_clock::now();
            std::vector<float> audio;
            sched.exec([&] {
                int T = 0;
                const std::vector<int> codes = codec.encode(src, T);
                audio = convert_voice(model, codec, codes, T, ref, ref_text, copt);
            });
            const double wall = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
            const double secs = (double) audio.size() / sr;
            printf("     %.2f s in %.2f s, %.2fx rt\n", secs, wall, wall > 0 ? secs / wall : 0.0);
            fflush(stdout);
            std::vector<uint8_t> pcm = to_pcm16(audio.data(), (int) audio.size());
            res.set_header("X-Sample-Rate", std::to_string(sr));
            res.set_header("X-Channels", "1");
            res.set_header("X-Sample-Format", "s16le");
            res.set_content((const char *) pcm.data(), pcm.size(), "audio/pcm");
        } catch (const std::exception & e) {
            fprintf(stderr, "conversion error: %s\n", e.what());
            api_fail(res, 500, "internal_error", "conversion failed");
        }
    });

    if (opts.webui) {
        svr.Get("/", [](const httplib::Request &, httplib::Response & res) {
            res.set_content(breeze_webui::index_html, "text/html");
        });
        svr.Get("/style.css", [](const httplib::Request &, httplib::Response & res) {
            res.set_content(breeze_webui::style_css, "text/css");
        });
        svr.Get("/i18n.js", [](const httplib::Request &, httplib::Response & res) {
            res.set_content(breeze_webui::i18n_js, "application/javascript");
        });
        svr.Get("/app.js", [](const httplib::Request &, httplib::Response & res) {
            res.set_content(breeze_webui::app_js, "application/javascript");
        });
        printf("web ui: http://%s:%d/\n", opts.host.c_str(), opts.port);
    }

    if (opts.talk) {
        svr.Get("/talk", [](const httplib::Request &, httplib::Response & res) {
            res.set_content(breeze_webui::talk_html, "text/html");
        });
        svr.Get("/talk.css", [](const httplib::Request &, httplib::Response & res) {
            res.set_content(breeze_webui::talk_css, "text/css");
        });
        svr.Get("/talk.js", [](const httplib::Request &, httplib::Response & res) {
            res.set_content(breeze_webui::talk_js, "application/javascript");
        });
        svr.Get("/talk/config", [&, ws_port, sr](const httplib::Request &, httplib::Response & res) {
            res.set_content("{\"ws_port\":" + std::to_string(ws_port) + ",\"tyger\":" + json_quote(opts.tyger) +
                                ",\"sample_rate\":" + std::to_string(sr) + "}",
                            "application/json");
        });
        if (ws_port > 0) printf("voice call demo: http://%s:%d/talk\n", opts.host.c_str(), opts.port);
        else fprintf(stderr, "the voice call demo needs the websocket, drop --ws-port -1\n");
    }
    if (!opts.llm.empty()) add_llm_proxy(svr, opts.llm);

    if (!opts.api_key.empty()) {
        // checked before routing, so everything on the port is covered. health stays answerable
        // for probes and an options preflight carries no credentials to check
        svr.set_pre_routing_handler([&opts](const httplib::Request & req, httplib::Response & res) {
            if (req.method == "OPTIONS" || req.path == "/health") return httplib::Server::HandlerResponse::Unhandled;
            if (req.get_header_value("Authorization") == "Bearer " + opts.api_key)
                return httplib::Server::HandlerResponse::Unhandled;
            res.status = 401;
            res.set_header("WWW-Authenticate", "Bearer");
            res.set_content(api_error_body("unauthorized", "missing or invalid api key, send Authorization: Bearer <key>"),
                            "application/json");
            return httplib::Server::HandlerResponse::Handled;
        });
        printf("api key: required\n");
    }

    if (!opts.cors.empty()) {
        // post routing hits every response, errors and the chunked stream included
        svr.set_post_routing_handler([&](const httplib::Request & req, httplib::Response & res) {
            const std::string origin = cors_origin(opts.cors, req);
            if (origin.empty()) return;
            res.set_header("Access-Control-Allow-Origin", origin);
            res.set_header("Access-Control-Expose-Headers", "X-Sample-Rate, X-Channels, X-Sample-Format");
            if (origin != "*") res.set_header("Vary", "Origin");
        });
        // an origin off the list still gets a 204, just without the header, so the browser refuses it
        svr.Options(".*", [](const httplib::Request & req, httplib::Response & res) {
            res.set_header("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
            res.set_header("Access-Control-Max-Age", "86400");
            const std::string want = req.get_header_value("Access-Control-Request-Headers");
            if (!want.empty()) res.set_header("Access-Control-Allow-Headers", want);
            res.status = 204;
        });
        printf("cors: %s\n", opts.cors == "*" ? "any origin" : opts.cors.c_str());
    }

    printf("listening on http://%s:%d\n", opts.host.c_str(), opts.port);
    if (!svr.listen(opts.host, opts.port)) {
        fprintf(stderr, "failed to bind %s:%d\n", opts.host.c_str(), opts.port);
        stop_idle();
        sched.stop();
        return 1;
    }
    stop_idle();
    sched.stop();
    model.free();
    return 0;
}

}
