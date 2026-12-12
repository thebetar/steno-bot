// steno-langdetect: print Whisper's language probabilities as JSON.
//
// whisper-cli only reports the single most likely language. To pick the best
// of a restricted set (for example en/nl/pl) we need the probabilities, which
// libwhisper exposes via whisper_lang_auto_detect().
//
// Usage: steno-langdetect -m MODEL -f FILE.wav [-t THREADS] [-o OFFSET_MS] [-l en,nl,pl]
// Input: 16 kHz mono 16-bit PCM WAV. Uses 30 s of audio starting at OFFSET_MS.
// Output (stdout): {"top":"de","top_p":0.61,"probs":{"en":0.05,"nl":0.30,"pl":0.01}}

#include "whisper.h"

#include <cstdint>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <string>
#include <vector>

static void quiet_log(enum ggml_log_level, const char *, void *) {}

static uint32_t u32(const unsigned char * p) { return p[0] | (p[1] << 8) | (p[2] << 16) | ((uint32_t) p[3] << 24); }
static uint16_t u16(const unsigned char * p) { return (uint16_t) (p[0] | (p[1] << 8)); }

// Reads up to max_samples samples starting at skip_samples from a 16 kHz mono s16 WAV.
static bool read_wav(const std::string & path, size_t skip_samples, size_t max_samples,
                     std::vector<float> & out, std::string & err) {
    std::ifstream f(path, std::ios::binary);
    if (!f) { err = "cannot open input"; return false; }
    unsigned char hdr[12];
    if (!f.read((char *) hdr, 12) || memcmp(hdr, "RIFF", 4) != 0 || memcmp(hdr + 8, "WAVE", 4) != 0) {
        err = "not a RIFF/WAVE file"; return false;
    }
    bool have_fmt = false;
    for (;;) {
        unsigned char ch[8];
        if (!f.read((char *) ch, 8)) { err = "no data chunk"; return false; }
        uint32_t size = u32(ch + 4);
        if (memcmp(ch, "fmt ", 4) == 0) {
            if (size < 16 || size > 1024) { err = "bad fmt chunk"; return false; }
            std::vector<unsigned char> fmt(size);
            if (!f.read((char *) fmt.data(), size)) { err = "short fmt chunk"; return false; }
            if (u16(&fmt[0]) != 1 || u16(&fmt[2]) != 1 || u32(&fmt[4]) != 16000 || u16(&fmt[14]) != 16) {
                err = "expected 16 kHz mono 16-bit PCM"; return false;
            }
            have_fmt = true;
            if (size & 1) f.ignore(1);
        } else if (memcmp(ch, "data", 4) == 0) {
            if (!have_fmt) { err = "data before fmt"; return false; }
            f.seekg((std::streamoff) skip_samples * 2, std::ios::cur);
            std::vector<int16_t> buf(max_samples);
            f.read((char *) buf.data(), (std::streamsize) (max_samples * 2));
            size_t n = (size_t) (f.gcount() / 2);
            out.resize(n);
            for (size_t i = 0; i < n; i++) out[i] = (float) buf[i] / 32768.0f;
            return true;
        } else {
            f.seekg((std::streamoff) size + (size & 1), std::ios::cur);
        }
    }
}

static std::vector<std::string> split_csv(const std::string & s) {
    std::vector<std::string> parts;
    size_t start = 0;
    while (start <= s.size()) {
        size_t end = s.find(',', start);
        if (end == std::string::npos) end = s.size();
        if (end > start) parts.push_back(s.substr(start, end - start));
        start = end + 1;
    }
    return parts;
}

int main(int argc, char ** argv) {
    std::string model, file, langs = "en,nl,pl";
    int threads = 4;
    long offset_ms = 0;
    for (int i = 1; i < argc; i++) {
        std::string a = argv[i];
        auto next = [&]() -> std::string { return i + 1 < argc ? argv[++i] : ""; };
        if (a == "-m") model = next();
        else if (a == "-f") file = next();
        else if (a == "-t") threads = std::max(1, atoi(next().c_str()));
        else if (a == "-o") offset_ms = std::max(0L, atol(next().c_str()));
        else if (a == "-l") langs = next();
        else { fprintf(stderr, "unknown argument: %s\n", a.c_str()); return 2; }
    }
    if (model.empty() || file.empty()) {
        fprintf(stderr, "usage: %s -m MODEL -f FILE.wav [-t THREADS] [-o OFFSET_MS] [-l en,nl,pl]\n", argv[0]);
        return 2;
    }

    std::vector<float> pcm;
    std::string err;
    const size_t rate = WHISPER_SAMPLE_RATE;
    if (!read_wav(file, (size_t) offset_ms * rate / 1000, 30 * rate, pcm, err)) {
        fprintf(stderr, "error: %s\n", err.c_str());
        return 3;
    }
    if (pcm.empty()) { fprintf(stderr, "error: no audio at this offset\n"); return 3; }

    whisper_log_set(quiet_log, nullptr);
    whisper_context_params cparams = whisper_context_default_params();
    cparams.use_gpu = false;
    whisper_context * ctx = whisper_init_from_file_with_params(model.c_str(), cparams);
    if (!ctx) { fprintf(stderr, "error: failed to load model\n"); return 4; }

    std::vector<std::string> wanted = split_csv(langs);
    if (!whisper_is_multilingual(ctx)) {
        printf("{\"top\":\"en\",\"top_p\":1,\"probs\":{\"en\":1}}\n");
        whisper_free(ctx);
        return 0;
    }
    if (whisper_pcm_to_mel(ctx, pcm.data(), (int) pcm.size(), threads) != 0) {
        fprintf(stderr, "error: mel computation failed\n");
        whisper_free(ctx);
        return 5;
    }
    std::vector<float> probs(whisper_lang_max_id() + 1, 0.0f);
    int top = whisper_lang_auto_detect(ctx, 0, threads, probs.data());
    if (top < 0) {
        fprintf(stderr, "error: language detection failed\n");
        whisper_free(ctx);
        return 6;
    }
    printf("{\"top\":\"%s\",\"top_p\":%.6f,\"probs\":{", whisper_lang_str(top), probs[top]);
    bool first = true;
    for (const auto & l : wanted) {
        int id = whisper_lang_id(l.c_str());
        if (id < 0 || l.size() > 8) continue;
        printf("%s\"%s\":%.6f", first ? "" : ",", whisper_lang_str(id), probs[id]);
        first = false;
    }
    printf("}}\n");
    whisper_free(ctx);
    return 0;
}
