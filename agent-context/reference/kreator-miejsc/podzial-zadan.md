# Kreator miejsc AI — podział prac

> Plan prac, nie opis wdrożonej funkcji. Szczegóły zachowania i kryteria całości określają [wymagania](wymagania.md); [wstępna architektura](architektura-wstepna.md) opisuje kierunek techniczny i wyniki wcześniejszych prób.

Zadania 1–5 tworzą kompletny ręczny przepływ pracy z miejscem. Zadania 6–10 dodają AI i odbiór całego MVP. Ostatnia faza 11 obejmuje przegląd i optymalizację działającego kreatora. W każdym zadaniu należy uwzględnić odpowiednie zabezpieczenia, walidację i testy, także odmowę dostępu i obsługę błędów. Odbiór implementacji jest lokalny, na rzeczywistej bazie Firebase `places-dev`; wdrożenie wymaga osobnego zlecenia. Dla wspólnych szkiców ostatni zapis wygrywa, bez wersjonowania i wykrywania konfliktów edycji.

## 1. Lista miejsc i podstawy szkiców

Wejście do kreatora, wyszukiwanie, statusy, tworzenie i otwieranie wspólnych szkiców oraz usuwanie nowych nieopublikowanych szkiców. Dostęp tylko dla administratora. Strona szkicu ma trzy panele o regulowanej szerokości. Szczegóły zawiera [plan fazy 1](plan-fazy-1.md).

**Odbiór:** administrator tworzy szkic, znajduje go po ponownym wejściu i może go usunąć; nie może usunąć opublikowanego miejsca.

## 2. Formularz miejsca, wzmianki i mapa

Edycja danych miejsca, tagów, wzmianek i lokalizacji. Automatyczny zapis, stan zapisu, ponawianie po błędzie i ponowne otwieranie szkicu.

**Odbiór:** dane, wzmianki i lokalizacja pozostają w szkicu po zamknięciu i ponownym otwarciu. Błąd zapisu jest widoczny.

## 3. Materiały i powiązania ze wzmiankami

Dodawanie, edycja i usuwanie zdjęć oraz skanów, wybór grafiki głównej i powiązanie materiałów ze wzmiankami. Publiczny odczyt plików od przesłania, walidacja plików oraz obsługa ponowień i częściowych błędów. Sprzątanie nieużywanych plików jest osobnym zadaniem.

**Odbiór:** administrator dodaje materiał, wiąże go ze wzmianką i po ponownym otwarciu widzi plik i powiązanie. Pliki szkicu są dostępne publicznie od przesłania, lecz nie pojawiają się na karcie przed publikacją miejsca.

## 4. Podgląd karty miejsca

Panel obok formularza, pokazujący zapisany szkic na podstawie istniejącej karty miejsca. Prezentuje dane, wzmianki, materiały i lokalizację oraz pozwala regulować szerokość paneli. Podgląd jest oznaczony jako szkic.

**Odbiór:** zapisane zmiany pojawiają się na karcie. Przy błędzie zapisu podgląd pokazuje ostatnią poprawnie zapisaną wersję, a formularz informuje o błędzie.

## 5. Publikacja i przywracanie

Walidacja pełnego szkicu, publikacja nowego miejsca lub zmian istniejącego wraz z materiałami oraz przywrócenie wersji opublikowanej. Obsługa błędów i ponowień.

**Odbiór:** administrator tworzy miejsce ręcznie, publikuje je w bazie dev, zmienia szkic i przywraca wersję opublikowaną. Ręczny proces pracy z miejscem jest kompletny.

## 6. Agent edytujący szkic i szacowany koszt

Agent Genkit zna model miejsca, aktualny szkic i kontekst rozmowy. Edytuje szkic przez wspólną logikę zapisu, a panel AI pokazuje rzeczywisty postęp. Backend przekazuje stan szkicu, a agent używa jednego narzędzia zapisu. Pusty nowy szkic może uzupełnić od razu. Przy pozostałych szkicach agent uzgadnia zmianę w rozmowie i interpretuje odpowiedź administratora. Ręczne zmiany są zapisywane przed uruchomieniem agenta, a podczas jego pracy formularz jest tylko do odczytu. Formularz i podgląd pokazują kolejne zapisy. Po każdej odpowiedzi panel pokazuje szacowany koszt odpowiedzi oraz sumę rozmowy.

**Odbiór lokalny przez właściciela.** Agent uzupełnia nowy pusty szkic bez dodatkowej zgody. Dla uzupełnionego szkicu proponuje zmianę opisu i dodanie wzmianki. Po odpowiedzi „Dodaj wzmiankę, ale nie zmieniaj opisu” zapisuje wzmiankę. Odrzucenie osobnej propozycji pozostawia szkic bez zmian. Po każdej odpowiedzi panel aktualizuje szacunek kosztu.

## 7. Prywatne źródła agenta

Panel AI udostępnia listę, przesyłanie, ponawianie i usuwanie prywatnych PDF-ów oraz obrazów. Pliki pozostają przy miejscu po publikacji i przywróceniu wersji. Usunięcie nowego szkicu usuwa przypisane źródła. Historia rozmowy pozostaje w pamięci edytora.

Agent dobiera potrzebne źródło i zleca Gemini analizę całego wybranego PDF-u do ustalonego limitu stron albo obrazu. Pokazuje postęp, wskazuje źródło i stronę oraz zgłasza problemy. Każdy odczyt mierzy czas, koszt i liczbę tokenów odzyskanych z automatycznego cache. Ekstrakcję tekstu i OCR oceniamy w fazie 11. Odczyt linków podanych w czacie dodano osobno po fazie 7. Jawny cache kontekstu pozostaje odłożony.

**Odbiór.** Administrator dodaje PDF i obraz, prosi o wykorzystanie źródeł i sprawdza wskazania stron oraz koszt. Zadaje trzy różne pytania o ten sam PDF w krótkim odstępie i zapisuje czasy, koszty oraz liczbę tokenów z cache osobno dla każdego odczytu. Po ponownym otwarciu, publikacji i przywróceniu źródła pozostają dostępne. Ponowne otwarcie pokazuje pusty czat. Usunięcie testowego nowego szkicu usuwa jego źródła.

## 8. Skany z ramką przygotowane przez AI

Agent wybiera stronę i ustala, czy dodać ją w całości, czy zaznaczyć fragment ramką. Po zgodzie administratora materiał jest zapisywany w szkicu, a w wariancie z ramką zapis poprzedza wywołanie narzędzia rysującego. Gotowy skan i jego opcjonalne powiązanie ze wzmianką są widoczne na karcie szkicu po zapisie.

[Plan techniczny fazy 8](plan-fazy-8.md) określa kontrakt narzędzia, zapis materiału i kryteria odbioru.

**Odbiór:** dla wielostronicowego PDF-u administrator prosi o fragment strony i widzi skan z ramką oraz jego powiązanie ze wzmianką w podglądzie szkicu.

## 9. Wspólne wskazówki dla AI

Edycja, zapis i przywracanie dodatkowych wskazówek administratora na stronie listy miejsc. Wskazówki są wspólne, pokazują czas ostatniej zmiany i działają bez wydania nowej wersji aplikacji. Uzupełniają stałą instrukcję i nie zastępują zabezpieczeń ani walidacji.

**Odbiór:** zmiana wskazówek jest dostępna kolejnemu uruchomieniu agenta, także po ponownym otwarciu strony; można przywrócić wartości domyślne.

## 10. Koszty, limity i odbiór całości

Konfigurowalny limit kosztu z domyślną wartością **1 USD na zadanie**, prezentacja jego stanu oraz weryfikacja szacunku kosztu z zadania 6. Pełny scenariusz z rzeczywistym Gemini i reprezentatywnym skanem; sprawdzenie błędów, utraty połączenia i ponownego otwarcia. Weryfikacja całości oraz aktualizacja właściwej dokumentacji.

**Odbiór:** przechodzi lokalny scenariusz od utworzenia szkicu przez źródła i edycję agenta po publikację w bazie dev. Osobno sprawdzono odrzucenie, edycję istniejącego miejsca, przywrócenie oraz usuwanie szkicu.

## 11. Przegląd architektury, kosztu i skuteczności agenta

Po odbiorze fazy 10 mierzymy działający kreator na powtarzalnych scenariuszach. Zestaw obejmuje pusty i uzupełniony szkic, doprecyzowanie lub odrzucenie propozycji, dłuższą rozmowę, niedostępny link oraz odczyt wzmianki i przygotowanie ramki na reprezentatywnym skanie. Dla każdego scenariusza opisujemy oczekiwany wynik przed pomiarem.

- **Skuteczność.** Mierzymy odsetek poprawnie ukończonych zadań, zgodność ze źródłami i zakresem zgody, kompletność zapisów oraz liczbę poprawek administratora. Porównujemy działanie przy brakujących lub niejednoznacznych danych, błędach usług i zerwaniu połączenia.
- **Koszt i czas.** Mierzymy koszt ukończonego zadania, zużycie tokenów, liczbę wywołań modelu i ponowień, czas do pierwszej użytecznej odpowiedzi oraz czas do zakończenia. Oddzielnie uwzględniamy przetwarzanie źródeł i skanów, Functions, Firestore, Storage i monitoring. Porównujemy szacunki z dostępnymi danymi rozliczeniowymi.
- **Architektura.** Oceniamy wybór modelu, podział pracy między model a zwykły kod, pętlę narzędzi, sposób pobierania źródeł, zapisy i odzyskiwanie stanu. Porównujemy obecną historię rozmowy z budżetem kontekstu i zachowywaniem ważnych ustaleń, w tym dokładnej treści propozycji oczekującej na zgodę. Sprawdzamy rzeczywisty udział tokenów z cache i wartość stabilnego początku żądania, zanim rozważymy osobny cache. Uwzględniamy granice dostępu, prywatność danych i utrzymanie rozwiązania.
- **Odczyt źródeł i OCR.** Porównujemy trzy warianty na tych samych dokumentach i pytaniach. Punktem odniesienia jest przekazanie wybranego PDF-u bezpośrednio do Gemini. Drugi wariant używa PDF.js do ekstrakcji istniejącej warstwy tekstowej i wyszukiwania zapisanych fragmentów z numerami stron. Trzeci dodaje Google OCR dla skanów bez tekstu lub stron o słabej jakości odczytu. Dwa warianty z ekstrakcją używają oryginału do sprawdzania obrazu i wycinków. Zestaw obejmuje gazetę z wzmianką o wyszynku piwa H. Mullera, inne trudne przykłady wielokolumnowego druku z tekstem oraz dłuższy skan bez tekstu. Dla każdego wariantu mierzymy znalezione wzmianki, poprawność cytatów i numerów stron, czas, koszt całego zadania oraz ponowne pytania o ten sam dokument. Osobno zapisujemy koszt przygotowania lub ponowienia OCR, koszt przechowania wyniku i udział tokenów z cache. Na podstawie wyników rozstrzygamy, czy zapisywać tekst po przesłaniu i kiedy uruchamiać OCR.
- **Katalog tagów.** Zastępujemy stałą `PLACE_TAGS` wspólnym katalogiem pobieranym dynamicznie przez formularz i backend agenta. Udostępniamy chronione API, przez które administrator dodaje tag do katalogu. Gdy istniejące tagi nie opisują miejsca wystarczająco dobrze, agent może zaproponować nowy tag wraz z uzasadnieniem. Dodanie do katalogu wymaga akceptacji administratora, a API sprawdza poprawność danych i odrzuca duplikaty. Po dodaniu tag ma być dostępny w formularzu i dla agenta bez ponownego wdrożenia. Zachowujemy identyfikatory dotychczasowych tagów i ich przypisania do miejsc.

**Odbiór:** zapisujemy wyniki wersji wyjściowej i wybranych wariantów na tym samym zestawie zadań. Wprowadzamy usprawnienia uzasadnione pomiarem, ponawiamy pomiary i dokumentujemy decyzje. Sprawdzamy, czy zysk kosztu lub czasu zachowuje uzgodnioną jakość redakcyjną i zasady bezpieczeństwa.

## Kolejność i zależności

Zadania 1–5 realizujemy w kolejności listy. Zadanie 6 korzysta ze szkicu, edytora i podglądu; zadanie 7 rozszerza agenta o źródła. Zadanie 8 zależy od obsługi materiałów z zadania 3 i dokumentów z zadania 7. Zadanie 9 można realizować równolegle z pracami nad agentem. Zadanie 10 weryfikuje całość. Limity potrzebne do bezpiecznego uruchomienia agenta muszą powstać wraz z nim; zadanie 10 domyka ich prezentację i odbiór. Zadanie 11 następuje po odbiorze fazy 10 i wykorzystuje działającą wersję jako punkt odniesienia.
