#pragma once

#include <cstdint>
#include <iterator>
#include <string_view>

#include <ghostty/vt.h>

namespace t3terminal {

// Share the clipboard formatter with URL detection. A terminal's soft wraps
// must disappear, but a newline printed by the command must survive.
template <typename Consumer>
void WithSelectionText(GhosttyTerminal terminal, const GhosttySelection& selection,
                       Consumer consume) {
  GhosttyFormatter formatter = nullptr;
  if (ghostty_formatter_terminal_new(nullptr, &formatter, terminal) != GHOSTTY_SUCCESS) return;
  const bool unwrap = true;
  uint8_t* bytes = nullptr;
  size_t len = 0;
  const bool ok =
      ghostty_formatter_set(formatter, GHOSTTY_FORMATTER_OPT_SELECTION, &selection) ==
          GHOSTTY_SUCCESS &&
      ghostty_formatter_set(formatter, GHOSTTY_FORMATTER_OPT_UNWRAP, &unwrap) ==
          GHOSTTY_SUCCESS &&
      ghostty_formatter_format_alloc(formatter, nullptr, &bytes, &len) == GHOSTTY_SUCCESS;
  ghostty_formatter_free(formatter);
  if (!ok || bytes == nullptr) return;
  consume(std::string_view(reinterpret_cast<const char*>(bytes), len));
  ghostty_free(nullptr, bytes, len);
}

// The default word boundaries split a login URL at the colon. Ask Ghostty
// for the whole token, including off-screen rows, then fall back to its
// normal word selection for anything other than a web link.
inline bool SelectWordOrUrl(GhosttyTerminal terminal, GhosttyTerminalSelectWordOptions options,
                            GhosttySelection* selection) {
  constexpr uint32_t boundaries[] = {' ', '\t', '\n', '\r', '"', '\'', '<', '>', '`'};
  auto link = options;
  link.boundary_codepoints = boundaries;
  link.boundary_codepoints_len = std::size(boundaries);
  if (ghostty_terminal_select_word(terminal, &link, selection) == GHOSTTY_SUCCESS) {
    bool is_url = false;
    WithSelectionText(terminal, *selection, [&](std::string_view text) {
      is_url = text.substr(0, 8) == "https://" || text.substr(0, 7) == "http://";
    });
    if (is_url) return true;
  }
  return ghostty_terminal_select_word(terminal, &options, selection) == GHOSTTY_SUCCESS;
}

}  // namespace t3terminal
