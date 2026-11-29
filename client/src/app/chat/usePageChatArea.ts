import { useTool } from '@hashbrownai/react';
import { useRef } from 'react';
import { matchPath, useLocation } from 'react-router-dom';
import { fetchYalla, type BookSummary } from '../yalla/yalla-api';
import type { ChatArea } from './chat-area';
import { section } from './prompt-sections';

/** The chapter number a publish into this book gives: one after its highest, archived ones included. */
export function nextChapterOf(book: Pick<BookSummary, 'chapters'>): string {
  return String(Math.max(0, ...book.chapters.map((chapter) => Number(chapter.chapter) || 0)) + 1);
}

/** What the chat is told about the page at `pathname`, before the book is fetched. */
export function pageOf(
  pathname: string,
): { page: 'yalla-chapter'; book: string; chapter: string } | { page: 'yalla-book'; book: string } | { page: 'draft'; draftId: string } | { page: 'other' } {
  const chapter = matchPath('/yalla/books/:book/chapters/:chapter/*', pathname);
  if (chapter?.params.book && chapter.params.chapter) return { page: 'yalla-chapter', book: chapter.params.book, chapter: chapter.params.chapter };
  const book = matchPath('/yalla/books/:book', pathname);
  if (book?.params.book) return { page: 'yalla-book', book: book.params.book };
  const draft = matchPath('/games/drafts/:draftId', pathname);
  if (draft?.params.draftId) return { page: 'draft', draftId: draft.params.draftId };
  return { page: 'other' };
}

/**
 * The page the user is looking at (docs/hashbrown/creating-games-with-hashbrown-improvements.md,
 * C4): read with `getCurrentPage` when the user says "this book" or "this
 * chapter", so the system prompt stays the same as they move around.
 */
export function usePageChatArea(): ChatArea {
  const location = useLocation();
  // Read in the handler, so the tool doesn't change on every navigation.
  const pathname = useRef(location.pathname);
  pathname.current = location.pathname;

  const getCurrentPage = useTool({
    name: 'getCurrentPage',
    description:
      'The page the user has open now. On a YALLA book or chapter page: the book (slug, title, owner, language), ' +
      'the chapter, and nextChapter, the number a new chapter in this book would get. canAddChapters is true only ' +
      'for the user\'s own books. On a Draft Game page: the draftId.',
    handler: async () => {
      const path = pathname.current;
      const page = pageOf(path);
      if (page.page === 'draft' || page.page === 'other') return { ...page, path };
      try {
        const book = await fetchYalla<BookSummary>(`/books/${encodeURIComponent(page.book)}`, { cache: false });
        const owner = book.owner ?? 'built-in';
        const chapter = page.page === 'yalla-chapter' ? book.chapters.find((item) => item.chapter === page.chapter) : undefined;
        return {
          page: page.page,
          path,
          book: book.book,
          title: book.title,
          owner,
          language: book.language,
          canAddChapters: owner === 'mine',
          nextChapter: nextChapterOf(book),
          ...(page.page === 'yalla-chapter'
            ? { chapter: page.chapter, chapterTitle: chapter ? chapter.titleNative || chapter.titleTarget : null }
            : {}),
        };
      } catch (error) {
        return { ...page, path, error: error instanceof Error ? error.message : 'Could not read the book.' };
      }
    },
    deps: [],
  });

  return {
    tools: [getCurrentPage],
    prompt: section`
      ## The open page
      When the user says "this book", "this chapter", "this draft" or "this
      page", call getCurrentPage to find out what they have open. Never guess
      it from earlier in the conversation: they may have moved since.
    `,
  };
}
