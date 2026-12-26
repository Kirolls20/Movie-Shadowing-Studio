"""Subtitle languages offered by the discovery UI.

The list is static configuration (not provider results). Common languages are
flagged so the UI can show them first, and every entry carries its native name.
"""

from __future__ import annotations

COMMON_LANGUAGE_CODES = [
    "en",
    "es",
    "fr",
    "de",
    "it",
    "pt",
    "ru",
    "ar",
    "hi",
    "ja",
    "ko",
    "zh",
    "tr",
    "pl",
    "nl",
    "uk",
    "sv",
]

# (code, English name, native name)
_RAW: list[tuple[str, str, str]] = [
    ("en", "English", "English"),
    ("es", "Spanish", "Español"),
    ("fr", "French", "Français"),
    ("de", "German", "Deutsch"),
    ("it", "Italian", "Italiano"),
    ("pt", "Portuguese", "Português"),
    ("pt-BR", "Portuguese (Brazil)", "Português (Brasil)"),
    ("ru", "Russian", "Русский"),
    ("ar", "Arabic", "العربية"),
    ("hi", "Hindi", "हिन्दी"),
    ("ja", "Japanese", "日本語"),
    ("ko", "Korean", "한국어"),
    ("zh", "Chinese", "中文"),
    ("zh-TW", "Chinese (Traditional)", "中文（繁體）"),
    ("tr", "Turkish", "Türkçe"),
    ("pl", "Polish", "Polski"),
    ("nl", "Dutch", "Nederlands"),
    ("uk", "Ukrainian", "Українська"),
    ("sv", "Swedish", "Svenska"),
    ("da", "Danish", "Dansk"),
    ("fi", "Finnish", "Suomi"),
    ("no", "Norwegian", "Norsk"),
    ("cs", "Czech", "Čeština"),
    ("el", "Greek", "Ελληνικά"),
    ("he", "Hebrew", "עברית"),
    ("id", "Indonesian", "Bahasa Indonesia"),
    ("vi", "Vietnamese", "Tiếng Việt"),
    ("th", "Thai", "ไทย"),
    ("ro", "Romanian", "Română"),
    ("hu", "Hungarian", "Magyar"),
    ("bg", "Bulgarian", "Български"),
    ("hr", "Croatian", "Hrvatski"),
    ("sr", "Serbian", "Српски"),
    ("sk", "Slovak", "Slovenčina"),
    ("sl", "Slovenian", "Slovenščina"),
    ("fa", "Persian", "فارسی"),
    ("ur", "Urdu", "اردو"),
    ("bn", "Bengali", "বাংলা"),
    ("ta", "Tamil", "தமிழ்"),
    ("te", "Telugu", "తెలుగు"),
    ("ms", "Malay", "Bahasa Melayu"),
    ("fil", "Filipino", "Filipino"),
    ("sw", "Swahili", "Kiswahili"),
    ("ca", "Catalan", "Català"),
    ("eu", "Basque", "Euskara"),
    ("gl", "Galician", "Galego"),
    ("et", "Estonian", "Eesti"),
    ("lv", "Latvian", "Latviešu"),
    ("lt", "Lithuanian", "Lietuvių"),
    ("is", "Icelandic", "Íslenska"),
    ("sq", "Albanian", "Shqip"),
    ("mk", "Macedonian", "Македонски"),
    ("bs", "Bosnian", "Bosanski"),
    ("be", "Belarusian", "Беларуская"),
    ("kk", "Kazakh", "Қазақша"),
    ("az", "Azerbaijani", "Azərbaycan"),
    ("hy", "Armenian", "Հայերեն"),
    ("ka", "Georgian", "ქართული"),
    ("km", "Khmer", "ខ្មែរ"),
]


def languages() -> list[dict[str, object]]:
    result: list[dict[str, object]] = []
    for code, name, native in _RAW:
        result.append(
            {
                "code": code,
                "name": name,
                "nativeName": native,
                "common": code in COMMON_LANGUAGE_CODES,
            }
        )
    # Common languages first (in COMMON_LANGUAGE_CODES order), then the rest.
    order = {code: i for i, code in enumerate(COMMON_LANGUAGE_CODES)}
    result.sort(key=lambda item: (0 if item["common"] else 1, order.get(str(item["code"]), 999), str(item["name"])))
    return result


def language_name(code: str) -> str:
    wanted = (code or "").strip().lower()
    for item_code, name, native in _RAW:
        if item_code.lower() == wanted or item_code.split("-")[0].lower() == wanted:
            return native or name
    return code


def language_english_name(code: str) -> str:
    wanted = (code or "").strip().lower()
    for item_code, name, _native in _RAW:
        if item_code.lower() == wanted or item_code.split("-")[0].lower() == wanted:
            return name
    return code
