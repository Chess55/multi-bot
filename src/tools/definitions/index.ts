import type {
  AIToolDefinition,
  ToolExecuteFunction,
} from "../../types/tools.js";

import {
  definition as downloadSocialDef,
  execute as executeDownloadSocial,
} from "./socialDownload.js";

import {
  definition as downloadYoutubeDef,
  execute as executeDownloadYoutube,
} from "./downloadYoutube.js";

import {
  definition as pinterestSearchDef,
  execute as executePinterestSearch,
} from "./pinterestSearch.js";

import {
  definition as galleryDlStickerDef,
  execute as executeGalleryDlSticker,
} from "./galleryDlSticker.js";

import {
  definition as webFetchDef,
  execute as executeWebFetch,
} from "./webFetch.js";

import {
  definition as webSearchDef,
  execute as executeWebSearch,
} from "./webSearch.js";

import {
  definition as generateImageDef,
  execute as executeGenerateImage,
} from "./generateImage.js";

import {
  definition as universityOfGhanaDef,
  execute as executeUniversityOfGhana,
} from "./universityOfGhana.js";

import {
  definition as calculateDef,
  execute as executeCalculate,
} from "./calculate.js";

import {
  definition as weatherDef,
  execute as executeWeather,
} from "./weather.js";

import {
  definition as defineWordDef,
  execute as executeDefineWord,
} from "./defineWord.js";

import {
  definition as translateTextDef,
  execute as executeTranslateText,
} from "./translateText.js";

import {
  definition as wikipediaDef,
  execute as executeWikipedia,
} from "./wikipedia.js";

import {
  definition as convertCurrencyDef,
  execute as executeConvertCurrency,
} from "./convertCurrency.js";

import {
  definition as rememberFactDef,
  execute as executeRememberFact,
} from "./rememberFact.js";

import {
  definition as recallFactsDef,
  execute as executeRecallFacts,
} from "./recallFacts.js";

import {
  definition as setReminderDef,
  execute as executeSetReminder,
} from "./setReminder.js";

import {
  definition as listRemindersDef,
  execute as executeListReminders,
} from "./listReminders.js";

import {
  definition as cancelReminderDef,
  execute as executeCancelReminder,
} from "./cancelReminder.js";

import {
  definition as getNewsDef,
  execute as executeGetNews,
} from "./getNews.js";

import {
  definition as tellJokeDef,
  execute as executeTellJoke,
} from "./tellJoke.js";

import {
  definition as getTriviaDef,
  execute as executeGetTrivia,
} from "./getTrivia.js";

import {
  definition as getLyricsDef,
  execute as executeGetLyrics,
} from "./getLyrics.js";

import {
  definition as findSynonymsDef,
  execute as executeFindSynonyms,
} from "./findSynonyms.js";

import {
  definition as getRandomFactDef,
  execute as executeGetRandomFact,
} from "./getRandomFact.js";

import {
  definition as getAdviceDef,
  execute as executeGetAdvice,
} from "./getAdvice.js";

import {
  definition as searchSongDef,
  execute as executeSearchSong,
} from "./searchSong.js";

import {
  definition as generateQrDef,
  execute as executeGenerateQr,
} from "./generateQr.js";

import {
  definition as randomAnimalImageDef,
  execute as executeRandomAnimalImage,
} from "./randomAnimalImage.js";

export const downloadSocialMedia = downloadSocialDef;
export const downloadYoutube = downloadYoutubeDef;
export const pinterestSearch = pinterestSearchDef;
export const galleryDlSticker = galleryDlStickerDef;
export const pinterestSticker = galleryDlStickerDef;
export const webFetch = webFetchDef;
export const webSearch = webSearchDef;
export const generateImage = generateImageDef;

export {
  executeDownloadSocial,
  executeDownloadYoutube,
  executePinterestSearch,
  executeGalleryDlSticker,
  executeWebFetch,
  executeWebSearch,
  executeGenerateImage,
};

/**
 * All tools with their definitions and execute functions, ready for registration.
 */
export const allTools: Array<{
  name: string;
  definition: AIToolDefinition;
  execute: ToolExecuteFunction;
}> = [
  {
    name: "download_social_media",
    definition: downloadSocialDef,
    execute: executeDownloadSocial,
  },
  {
    name: "download_youtube",
    definition: downloadYoutubeDef,
    execute: executeDownloadYoutube,
  },
  {
    name: "pinterest_search",
    definition: pinterestSearchDef,
    execute: executePinterestSearch,
  },
  {
    name: "gallery_dl_sticker",
    definition: galleryDlStickerDef,
    execute: executeGalleryDlSticker,
  },
  // Alias: keep the legacy tool name working for models that still call it.
  {
    name: "pinterest_sticker",
    definition: galleryDlStickerDef,
    execute: executeGalleryDlSticker,
  },
  {
    name: "web_fetch",
    definition: webFetchDef,
    execute: executeWebFetch,
  },
  {
    name: "web_search",
    definition: webSearchDef,
    execute: executeWebSearch,
  },
  {
    name: "generate_image",
    definition: generateImageDef,
    execute: executeGenerateImage,
  },
  {
    name: "university_of_ghana",
    definition: universityOfGhanaDef,
    execute: executeUniversityOfGhana,
  },
  {
    name: "calculate",
    definition: calculateDef,
    execute: executeCalculate,
  },
  {
    name: "get_weather",
    definition: weatherDef,
    execute: executeWeather,
  },
  {
    name: "define_word",
    definition: defineWordDef,
    execute: executeDefineWord,
  },
  {
    name: "translate_text",
    definition: translateTextDef,
    execute: executeTranslateText,
  },
  {
    name: "wikipedia",
    definition: wikipediaDef,
    execute: executeWikipedia,
  },
  {
    name: "convert_currency",
    definition: convertCurrencyDef,
    execute: executeConvertCurrency,
  },
  {
    name: "remember_fact",
    definition: rememberFactDef,
    execute: executeRememberFact,
  },
  {
    name: "recall_facts",
    definition: recallFactsDef,
    execute: executeRecallFacts,
  },
  {
    name: "set_reminder",
    definition: setReminderDef,
    execute: executeSetReminder,
  },
  {
    name: "list_reminders",
    definition: listRemindersDef,
    execute: executeListReminders,
  },
  {
    name: "cancel_reminder",
    definition: cancelReminderDef,
    execute: executeCancelReminder,
  },
  {
    name: "get_news",
    definition: getNewsDef,
    execute: executeGetNews,
  },
  {
    name: "tell_joke",
    definition: tellJokeDef,
    execute: executeTellJoke,
  },
  {
    name: "get_trivia",
    definition: getTriviaDef,
    execute: executeGetTrivia,
  },
  {
    name: "get_lyrics",
    definition: getLyricsDef,
    execute: executeGetLyrics,
  },
  {
    name: "find_synonyms",
    definition: findSynonymsDef,
    execute: executeFindSynonyms,
  },
  {
    name: "get_random_fact",
    definition: getRandomFactDef,
    execute: executeGetRandomFact,
  },
  {
    name: "get_advice",
    definition: getAdviceDef,
    execute: executeGetAdvice,
  },
  {
    name: "search_song",
    definition: searchSongDef,
    execute: executeSearchSong,
  },
  {
    name: "generate_qr",
    definition: generateQrDef,
    execute: executeGenerateQr,
  },
  {
    name: "random_animal_image",
    definition: randomAnimalImageDef,
    execute: executeRandomAnimalImage,
  },
];
