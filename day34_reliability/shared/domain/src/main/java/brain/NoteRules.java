package brain;

/** Platform-free invariants, shared by Android and the server. */
public final class NoteRules {
    private NoteRules() {}
    public static final int MAX_TEXT = 50_000;

    public static boolean validText(String text) {
        return text != null && text.length() <= MAX_TEXT
                && text.codePoints().anyMatch(c -> !Character.isWhitespace(c));
    }

    public static boolean matchesVersion(long baseVersion, long currentVersion) {
        return baseVersion >= 0 && currentVersion == baseVersion;
    }

    public static boolean allowCloud(boolean privateNote, boolean deleted) {
        return !privateNote && !deleted;
    }
}
