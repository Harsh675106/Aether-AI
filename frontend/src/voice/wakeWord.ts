export class RegexWakeWordDetector {
  private escapePattern(text: string): string {
    return text.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
  }

  private normalized(text: string): string {
    return text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  private variants(wakeWord: string): string[] {
    const rawLower = wakeWord.toLowerCase().trim();
    const normalized = this.normalized(wakeWord);
    const collapsed = normalized.replace(/\s+/g, "");
    const variants = new Set<string>([rawLower, normalized, collapsed]);

    if (collapsed.startsWith("ae") && collapsed.length > 1) {
      variants.add(collapsed.slice(1));
    }

    if (collapsed.startsWith("a") && collapsed.length > 1) {
      variants.add(collapsed.slice(1));
    }

    for (const variant of [
      "ether",
      "either",
      "ither",
      "aither",
      "ayther",
      "eyther",
      "hey aether",
      "hey ether",
      "ok aether",
      "hi aether",
      "hello aether",
    ]) {
      variants.add(variant);
    }

    return [...variants].filter(Boolean).sort((a, b) => b.length - a.length);
  }

  matches(transcript: string, wakeWord: string): boolean {
    const rawTranscript = transcript.toLowerCase();
    return this.variants(wakeWord).some((variant) => {
      const escaped = this.escapePattern(variant);
      const pattern = new RegExp(
        `(?:^|[\\s,.:;!?\\(\\)\\[\\]])${escaped}(?:$|[\\s,.:;!?\\(\\)\\[\\]])`,
        "i"
      );
      return pattern.test(rawTranscript);
    });
  }

  strip(transcript: string, wakeWord: string): string {
    let cleaned = transcript;

    for (const variant of this.variants(wakeWord)) {
      const escaped = this.escapePattern(variant);
      const pattern = new RegExp(
        `(?:^|[\\s,.:;!?\\(\\)\\[\\]])${escaped}(?:$|[\\s,.:;!?\\(\\)\\[\\]])`,
        "ig"
      );
      cleaned = cleaned.replace(pattern, " ");
    }

    return cleaned.replace(/\s+/g, " ").trim().replace(/^[,.:;!?]+|[,.:;!?]+$/g, "");
  }
}

