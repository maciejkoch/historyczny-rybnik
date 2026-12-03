# Biblioteka źródeł i rejestr miejsc

Plan MVP uzgodniony 3 grudnia 2026 r. Każda faza ma osobny zakres i odbiór oraz będzie realizowana w osobnym czacie. Fazy wykonujemy w kolejności 1 → 2 → 3.

Kreator jest punktem wejścia do strony **Źródła**. Administrator dodaje tam dokument, analiza uzupełnia rejestr, a agent kreatora wyszukuje w nim materiały do opracowania bieżącego szkicu. Rejestr jest prywatnym katalogiem obiektów wykrytych w dokumentach. Jego wpisy mają własne identyfikatory i wskazują wyłącznie dokumenty Biblioteki, bez powiązań ze szkicami lub miejscami w aplikacji.

## Faza 1. Biblioteka i strona Źródła

- W nagłówku kreatora dodaj przycisk **Źródła**. Strona zawiera pole przesyłania PDF-u lub obrazu, listę dokumentów z podglądem oryginału i tabelę rejestru **Nazwa | Opis | Źródła**. Przycisk **Wróć do kreatora** otwiera widok, z którego użytkownik przyszedł, także konkretny szkic.
- Podłącz przesyłanie, listę, podgląd i usuwanie dokumentu po potwierdzeniu. Usunięcie obejmuje oryginał i metadane Biblioteki. Tabela rejestru jest tylko do odczytu. W kolumnie **Źródła** pokazuj tytuł, wskazane strony i krótką notatkę. Odsyłacz do strony otwiera PDF w odpowiednim miejscu. Tabelę zaczną zasilać wyniki fazy 2.
- Oprzyj operacje o chroniony backend administratora i obecną walidację formatów. Wdrożone API sprawdza Firebase Auth, rolę administratora i App Check. Przy lokalnym odbiorze obowiązuje istniejący wyjątek opisany w SECURITY. Podgląd prywatnego oryginału przechodzi przez kontrolę uprawnień, a ścieżka w Storage pozostaje po stronie backendu.

### Model danych dla dev

| Zasób | Zawartość |
| --- | --- |
| `private/source-library/{sourceId}/original` w buckecie `historyczny-rybnik-dev-files` | Prywatny oryginał. `sourceId` jest niezależny od szkicu. |
| `librarySources/{sourceId}` w `places-dev` | Tytuł, nazwa pliku, format, rozmiar, liczba stron PDF-u, SHA-256, ścieżka w Storage i opcjonalny adres wydawcy. |
| `sourceRegistry/{registryId}` w `places-dev` | Nazwa, warianty nazw i krótki opis identyfikujący obiekt. Adres lub okres trafia do opisu, gdy można go ustalić ze źródła. |
| `sourceRegistry/{registryId}/sources/{sourceId}` | Strony lub zakresy stron oraz notatka o zawartości. Dla obrazu odsyłacz prowadzi do całego pliku. Tytuł pochodzi z katalogu dokumentów. |

**Odbiór.** Z otwartego szkicu przejdź do „Źródeł”, prześlij PDF i obraz, otwórz oryginał z listy i wróć do tego samego szkicu. Anuluj usunięcie dokumentu, a następnie potwierdź i sprawdź, czy dokument zniknął z Biblioteki. Sprawdź odmowę przesłania, odczytu i usunięcia bez uprawnień administratora.

## Faza 2. Analiza i automatyczna aktualizacja rejestru

Po przesłaniu dokumentu backend uruchamia analizę w tym samym żądaniu. Strona pokazuje spinner do zakończenia zapisu. Potem pobiera aktualną listę i tabelę. Przy błędzie wyświetla komunikat i akcję **Ponów**. MVP korzysta z jednego żądania, bez kolejki i listy statusów. Timeout klienta i backendu dobierz na podstawie prób z reprezentatywnymi dokumentami.

Agent indeksujący działa w Genkit w ramach jednego zadania, w dwóch krokach:

1. **Odczyt dokumentu.** Model dostaje cały PDF w jednym przebiegu, bez dzielenia na partie, lub pojedynczy obraz. Zwraca obiekty, dane identyfikujące i wskazania stron. Punktem wyjścia są obecne limity kreatora, w tym 20 MiB i 500 stron dla PDF-u.
2. **Dopasowanie do rejestru.** Model dostaje wynik odczytu i listę `{ id, name, description }` z `getRegistries()`. Przez `getRegistry(id)` może pobrać szczegóły kandydata. `ai.generate()` obsługuje krótką pętlę narzędzi z limitem `maxTurns`. Wynikiem jest lista operacji `create` i `update` do wykonania przez backend.

Nowy obiekt lub niepewne dopasowanie dostaje osobny wpis. Aktualizacja wymaga przesłanki identyfikującej ten sam obiekt, np. zgodnego adresu historycznego lub jednoznacznego opisu. Przy aktualizacji agent dodaje źródło i może zaproponować dopisanie informacji albo korektę wskazanego zdania z uzasadnieniem źródłowym. Zachowuje pozostałe ustalenia. Nierozstrzygnięte rozbieżności zapisuje w notatce przy źródle.

Backend sprawdza schemat wyniku, identyfikatory i zakresy stron. Zmianę opisu oraz powiązanie ze źródłem zapisuje razem. Ponowienie korzysta z tego samego `sourceId` i aktualizuje istniejące powiązanie zamiast dodawać duplikat. Przy zapisie sprawdź także, czy opis, na którym oparto propozycję, jest nadal aktualny.

Po udanym zakończeniu API zwraca szacowany koszt obu kroków na podstawie raportowanego użycia modelu. Strona wyświetla kwotę w PLN, korzystając z dotychczasowego sposobu liczenia kosztów kreatora. Kwota żyje w pamięci widoku i znika po odświeżeniu. Nie trafia do Firestore, Storage, historii ani logów aplikacji.

**Odbiór.** Prześlij dwa PDF-y o tym samym obiekcie. Po drugim w tabeli jest jeden wpis, opis zachowuje wcześniejsze informacje, a oba źródła mają właściwe strony. Sprawdź odrębne wpisy dla podobnie nazwanych obiektów, ponowienie bez duplikatów, czas i jakość odczytu długiego skanu oraz koszt widoczny po analizie i znikający po odświeżeniu.

## Faza 3. Podłączenie kreatora i przełączenie źródeł

Udostępnij agentowi kreatora trzy narzędzia odczytu:

| Narzędzie | Wynik |
| --- | --- |
| `getRegistries()` | Lista `{ id, name, description }`, z której agent wybiera kandydatów. |
| `getRegistry(id)` | Pełny wpis z wariantami nazw, opisem i źródłami, w tym `sourceId`, tytułami, stronami i notatkami. |
| `getSource(id, pages?)` | Odczyt prywatnego PDF-u lub obrazu po stronie backendu za pomocą obecnego mechanizmu kreatora. Agent dostaje wynik odczytu oraz dane do cytowania. |

Agent wybiera wpis, odczytuje wskazane strony, cytuje tytuł i numer strony oraz edytuje bieżący szkic zgodnie z obecnymi regułami. Przy pracy na PDF-ie może wykorzystać dotychczasowe generowanie skanu strony. Jeżeli dopasowanie obiektu pozostaje niepewne, agent przedstawia kandydatów przed zapisaniem zmian.

Skopiuj dotychczasowe prywatne załączniki z `creatorSourceSets` do Biblioteki i przeanalizuj je tym samym mechanizmem. Zachowaj pochodzenie, porównaj manifest i sumy plików oraz sprawdź wcześniejsze odwołania. Po zweryfikowaniu migracji przełącz kreator na Bibliotekę, usuń ze szkicu możliwość uploadu i odłącz usuwanie wspólnych źródeł od usuwania szkicu.

**Odbiór.** W innym szkicu wpisz „Uzupełnij o stolarni Głowik”. Agent sam wybiera rekord, otwiera wskazany dokument i cytuje właściwą stronę przy uzupełnianiu szkicu. Sprawdź odczyt migrowanego dokumentu i zachowanie wspólnych źródeł po usunięciu testowego szkicu.

## Punkty odniesienia

- [Bieżąca architektura i lokalny odbiór](../../../TECHNICAL.md)
- [Zasady bezpieczeństwa](../../../SECURITY.md)
- [Środowiska dev i produkcja](../mvp-1/srodowiska.md)
