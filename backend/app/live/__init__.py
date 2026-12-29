"""Live subtitles: transcribes the movie's own audio slightly ahead of playback.

`worker.py` runs in its own process so that the model never blocks playback or
the subtitle API, and so that all of its memory is released when it stops.
"""
