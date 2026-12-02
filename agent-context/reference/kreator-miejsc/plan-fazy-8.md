# Kreator miejsc — plan techniczny fazy 8

Plan implementacji na bazie `codex/creator` po PR #45. Gdy agent decyduje się zapisać skan, backend tworzy pełną stronę z ramką i miniaturę, dodaje materiał do szkicu i opcjonalnie wiąże go z istniejącą lub nową wzmianką. Administrator ogląda gotowy materiał w istniejącym podglądzie karty szkicu po zapisie.

Pierwsza wersja korzysta z PDF-ów dodanych do prywatnych źródeł bieżącego miejsca. Publiczny PDF znaleziony w rozmowie można pobrać i dodać jako plik źródłowy.

## Wybór strony i zapis przez agenta

1. Agent wybiera PDF przez `listSources` i ustala fizyczny numer strony przez `analyzeSource`, korzystając także z wyników wcześniejszego odczytu. Jeżeli administrator wskazał stronę, agent może użyć wskazanego numeru. Numeracja zaczyna się od `1` na początku pliku. Gdy analiza całego PDF-u przekracza istniejący limit i numeru nie udało się ustalić, agent prosi o numer strony lub krótszy PDF.
2. Agent stosuje zasady zapisu z fazy 6. W pustym nowym szkicu może zapisać zlecony skan od razu. Przy uzupełnionym szkicu opisuje plan w rozmowie i wywołuje zapis po zgodzie na dodanie skanu. Odmowa lub częściowa zgoda pomijająca materiał kończy ten przepływ przed wygenerowaniem skanu.
3. `editDraft` pozostaje jedynym narzędziem zapisu agenta. Jego wejście przyjmuje opcjonalne `framedScan: { sourceId, page, fragment, mentionId? }` obok pól szkicu. `fragment` to krótki opis lub cytat, a `mentionId` wskazuje wzmiankę w aktualnym szkicu lub dodawaną w tej samej operacji. Po pomyślnym zapisie agent podaje nazwę źródła, stronę i informację o powiązaniu ze wzmianką.

## Renderowanie w ramach zapisu

1. Backend sprawdza poprawność argumentów i planowanej zmiany szkicu, a następnie używa `openCreatorSources` w kontekście bieżącego szkicu. Przed pobraniem sprawdza typ źródła, numer strony, rozmiar i budżet tury. Oryginał jest weryfikowany przez dotychczasowy mechanizm odczytu źródeł.
2. PDF.js renderuje wyłącznie wskazaną stronę, z uwzględnieniem jej widocznego obszaru i obrotu. Bazą jest istniejący mechanizm workera z `creator-source-pdf.mjs`, z limitem czasu, rozmiaru obrazu i anulowaniem. Worker zachowuje ograniczenia parsowania z fazy 7 i nie pobiera zasobów wskazanych przez PDF. Na początku sprawdzamy renderowanie PDF-u tekstowego i skanu na Node 22 na macOS i Linuksie oraz zgodność ewentualnej zależności Canvas z runtime Functions.
3. Wewnątrz wywołania `editDraft` osobne wywołanie Gemini otrzymuje obraz całej strony oraz opis fragmentu. Model zwraca prostokąt `{ left, top, right, bottom }` lub zgłasza brak albo niejednoznaczność fragmentu. Współrzędne są całkowite od `0` do `1000`, liczone od lewego górnego rogu obrazu już po obrocie. Obraz wejściowy dla Gemini można proporcjonalnie zmniejszyć z zachowaniem całej strony.
4. Backend waliduje zakres, kolejność i minimalny rozmiar prostokąta. Sharp rysuje ramkę na pełnym obrazie i tworzy WebP oraz miniaturę z już naniesioną ramką. Przy krawędzi obrys rysujemy wewnątrz strony. Logikę kodowania i zapisu współdzielimy z ręcznym uploadem z `creator-material.mjs` tam, gdzie obowiązują te same zasady. Przy błędnym prostokącie lub braku jednoznacznego fragmentu narzędzie zwraca błąd bez zapisu materiału i pozostałych pól z tego wywołania.

Początkowy budżet to do dwóch prób na turę, maksymalnie 12 sekund dla pojedynczej rasteryzacji, 12 mln pikseli na stronę i 8 MiB na pełny WebP. Próby zakończone błędem również zużywają limit. Współbieżne rasteryzacje i bufory mają limit na proces. Wartości weryfikujemy na rzeczywistych skanach w granicach limitu czasu i pamięci funkcji AI. Koszt wywołania Gemini do wskazania ramki wchodzi do istniejącego szacunku odpowiedzi i rozmowy.

## Materiał, zapis i obsługa błędów

- Backend tworzy dane materiału, w tym wymiary, sumy plików i ścieżki, oraz dopisuje `materialId` do wskazanej wzmianki. Publiczny `sourceUrl` uzupełnia wyłącznie na podstawie znanego adresu publikacji. Oryginalny PDF pozostaje w prywatnym rejestrze źródeł.
- Pełny WebP i miniatura trafiają bezpośrednio do istniejących ścieżek materiałów w Storage. Jak przy ręcznym uploadzie, gotowe pliki są dostępne pod publicznymi adresami od przesłania. Backend sprawdza bieżący stan szkicu jak `patchCreatorAiDraft` i w jednej transakcji zapisuje metadane galeryjne, powiązanie ze wzmianką i pozostałe pola przekazane w tym wywołaniu. Po zatwierdzeniu transakcji istniejące zdarzenie `saved` aktualizuje formularz i kartę szkicu. Publiczna karta miejsca pokazuje zmiany po osobnej publikacji.
- Backend nadaje `materialId` raz dla danego zapisu i używa warunkowego tworzenia obiektów w Storage. Przy potwierdzonym błędzie zapisu usuwa wyłącznie generacje plików utworzone przez tę operację. Przy nieznanym wyniku transakcji sprawdza aktualny szkic przed sprzątaniem lub ponowieniem. Po przerwaniu połączenia edytor odczytuje stan szkicu jak dla pozostałych zapisów AI. Długotrwałe sprzątanie plików osieroconych po awarii procesu pozostaje w zakresie wspólnego zadania porządkowania materiałów.
- Przepływ korzysta z istniejącego chronionego API agenta i wyjątków opisanych w SECURITY. Backend czyta wyłącznie źródła bieżącego szkicu. Przed wdrożeniem sprawdzamy minimalne uprawnienia konta usługi do odczytu źródeł i obsługi materiałów.

## Kolejność implementacji i odbiór

1. Uruchomić rasteryzację pojedynczej strony z limitem. Sprawdzić geometrię na stronach pionowych, obróconych i przyciętych oraz czytelność ramki w miniaturze wielokolumnowego skanu.
2. Rozszerzyć `editDraft` o wskazanie strony i fragmentu, analizę wizualną, renderowanie i zapis. Sprawdzić pusty szkic, zgodę i odmowę w czacie, zgodę tylko na wzmiankę, źródło z innego szkicu, błędny numer strony, nieprawidłowy prostokąt, nieczytelny fragment, anulowanie, konflikt szkicu i częściowy błąd zapisu plików. Sprawdzić uprawnienia API i prywatność oryginału.
3. Odbiór odbywa się lokalnie z rzeczywistym Gemini i bazą `places-dev`. Na wielostronicowej gazecie administrator zleca dodanie skanu do wzmianki i po zapisie sprawdza wybraną stronę, ramkę, miniaturę i powiązanie na karcie szkicu. Materiał pozostaje dostępny po ponownym otwarciu edytora. Uruchomić testy backendu, odpowiednie testy emulatorów i `npm run build`. Po implementacji zaktualizować główny README, TECHNICAL i README zmienionych folderów.
