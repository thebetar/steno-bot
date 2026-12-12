# Builds whisper.cpp's whisper-cli plus our small language-detection helper,
# statically linked, into native/build/bin/. Used by scripts/build-whisper.sh.
cmake_minimum_required(VERSION 3.14)
project(steno_native C CXX)

set(WHISPER_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../vendor/whisper.cpp" CACHE PATH "whisper.cpp source")
set(CMAKE_RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/bin")

set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
set(WHISPER_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(WHISPER_BUILD_EXAMPLES ON CACHE BOOL "" FORCE)
set(WHISPER_BUILD_SERVER OFF CACHE BOOL "" FORCE)
set(WHISPER_SDL2 OFF CACHE BOOL "" FORCE)
set(WHISPER_CURL OFF CACHE BOOL "" FORCE)

add_subdirectory("${WHISPER_DIR}" whisper)

add_executable(steno-langdetect langdetect.cpp)
target_link_libraries(steno-langdetect PRIVATE whisper)
target_compile_features(steno-langdetect PRIVATE cxx_std_17)
