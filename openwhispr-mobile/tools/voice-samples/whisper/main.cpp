// Transcribes one 16 kHz mono PCM WAV with the settings whisper.rn 0.6.0 uses for the app:
// createTranscribeConfig and decodePcm16 in its RNWhisperJSI.cpp, on the CPU.
// Usage: voice-whisper <model> <wav> <language> <threads> [prompt], or voice-whisper --version
#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <iterator>
#include <string>
#include <vector>

#include "whisper.h"

static std::vector<float> readWav(const char *path) {
  std::ifstream file(path, std::ios::binary);
  std::vector<char> bytes((std::istreambuf_iterator<char>(file)), {});
  std::vector<float> audio;
  for (size_t at = 12; at + 8 <= bytes.size();) {
    uint32_t size = 0;
    std::memcpy(&size, &bytes[at + 4], 4);
    if (std::memcmp(&bytes[at], "data", 4) == 0) {
      const size_t end = std::min(bytes.size(), at + 8 + size);
      for (size_t i = at + 8; i + 1 < end; i += 2) {
        int16_t sample = 0;
        std::memcpy(&sample, &bytes[i], 2);
        audio.push_back(std::max(-1.0f, std::min(1.0f, sample / 32767.0f)));
      }
      break;
    }
    at += 8 + size + (size & 1);
  }
  return audio;
}

int main(int argc, char **argv) {
  if (argc == 2 && std::strcmp(argv[1], "--version") == 0) {
    std::puts(whisper_version());
    return 0;
  }
  if (argc < 5) return 2;
  whisper_context_params context = whisper_context_default_params();
  context.use_gpu = false;
  context.flash_attn = false;
  whisper_context *whisper = whisper_init_from_file_with_params(argv[1], context);
  const std::vector<float> audio = readWav(argv[2]);
  if (!whisper || audio.empty()) return 1;

  whisper_full_params params = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
  params.print_realtime = false;
  params.print_progress = false;
  params.print_timestamps = false;
  params.print_special = false;
  params.language = argv[3];
  params.n_threads = std::stoi(argv[4]);
  params.translate = false;
  params.no_context = true;
  params.single_segment = false;
  params.max_len = 0;
  params.token_timestamps = false;
  if (argc > 5) params.initial_prompt = argv[5];

  if (whisper_full(whisper, params, audio.data(), static_cast<int>(audio.size())) != 0) return 1;
  std::string text;
  for (int i = 0; i < whisper_full_n_segments(whisper); ++i) {
    text += whisper_full_get_segment_text(whisper, i);
  }
  std::fputs(text.c_str(), stdout);
  whisper_free(whisper);
  return 0;
}
