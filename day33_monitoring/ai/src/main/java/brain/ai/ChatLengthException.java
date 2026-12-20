package brain.ai;

/** Provider stopped generation at the token limit. Never carries partial content. */
public final class ChatLengthException extends RuntimeException {
    ChatLengthException() { super("finish_reason=length"); }
}
