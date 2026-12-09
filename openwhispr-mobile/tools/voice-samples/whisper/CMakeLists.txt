# Builds the whisper.cpp that whisper.rn compiles into the iPhone app, from the same sources and
# with its podspec's CPU flags.
cmake_minimum_required(VERSION 3.20)
project(voice-whisper C CXX)
set(CMAKE_CXX_STANDARD 20)
set(CPP ${CMAKE_CURRENT_SOURCE_DIR}/../../../node_modules/whisper.rn/cpp)
file(GLOB SOURCES
  ${CPP}/ggml*.c ${CPP}/ggml*.cpp ${CPP}/gguf.cpp ${CPP}/whisper.cpp
  ${CPP}/ggml-cpu/*.c ${CPP}/ggml-cpu/*.cpp
  ${CPP}/ggml-cpu/arch/arm/*.c ${CPP}/ggml-cpu/arch/arm/*.cpp)
add_executable(voice-whisper main.cpp ${SOURCES})
target_include_directories(voice-whisper PRIVATE ${CPP} ${CPP}/ggml-cpu)
target_compile_definitions(voice-whisper PRIVATE WSP_GGML_USE_CPU WSP_GGML_USE_ACCELERATE NDEBUG)
target_compile_options(voice-whisper PRIVATE -O3 -w)
target_link_libraries(voice-whisper "-framework Accelerate" "-framework Foundation")
