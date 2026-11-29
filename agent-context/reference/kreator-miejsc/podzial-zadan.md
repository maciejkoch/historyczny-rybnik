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

Agent Genkit zna model miejsca, aktualny szkic i kontekst rozmowy. Edytuje szkic przez wspólną logikę zapisu, a panel AI pokazuje rzeczywisty postęp. Nowy pusty szkic może uzupełnić od razu. Przy uzupełnionym szkicu agent krótko przedstawia zamierzony zakres w panelu AI i czeka na zatwierdzenie, odrzucenie lub odpowiedź tekstową. Instrukcja systemowa przypisuje modelowi interpretację zgody. Ręczne zmiany są zapisywane przed uruchomieniem agenta, a podczas jego pracy formularz jest tylko do odczytu. Formularz i podgląd pokazują kolejne zapisy. Po każdej odpowiedzi panel pokazuje szacowany koszt odpowiedzi oraz sumę rozmowy.

**Odbiór lokalny przez właściciela.** Agent uzupełnia nowy pusty szkic bez dodatkowej zgody. Dla uzupełnionego szkicu proponuje zmianę opisu i dodanie wzmianki. Po odpowiedzi „Dodaj wzmiankę, ale nie zmieniaj opisu” zapisuje wzmiankę. Odrzucenie osobnej propozycji pozostawia szkic bez zmian. Po każdej odpowiedzi panel aktualizuje szacunek kosztu.

## 7. Źródła dla agenta: PDF-y i linki

Linki podawane w rozmowie, prywatne przesyłanie dokumentów, lista i usuwanie PDF-ów, odczyt wybranych stron i analiza skanów. Ograniczenia przetwarzania, bezpieczny odczyt URL-i oraz zgłaszanie niedostępnych źródeł. PDF-y pozostają przy miejscu po publikacji i przywróceniu; usunięcie nowego szkicu usuwa jego dokumenty. Historia rozmowy nie jest trwale zapisywana.

**Odbiór:** administrator dodaje PDF i kilka linków; agent korzysta z dostępnych źródeł i zgłasza niedostępne. Po ponownym otwarciu szkicu PDF jest dostępny, a czat pusty.

## 8. Skany z ramką przygotowane przez AI

Agent wybiera stronę i fragment, a kod przygotowuje pełny skan z ramką i miniaturę. Podgląd skanu, powiązanie materiału ze wzmianką oraz sprzątanie porzuconych materiałów tymczasowych. Agent stosuje zasady zgody na zmiany szkicu z zadania 6.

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
- **Katalog tagów.** Zastępujemy stałą `PLACE_TAGS` wspólnym katalogiem pobieranym dynamicznie przez formularz i backend agenta. Udostępniamy chronione API, przez które administrator dodaje tag do katalogu. Gdy istniejące tagi nie opisują miejsca wystarczająco dobrze, agent może zaproponować nowy tag wraz z uzasadnieniem. Dodanie do katalogu wymaga akceptacji administratora, a API sprawdza poprawność danych i odrzuca duplikaty. Po dodaniu tag ma być dostępny w formularzu i dla agenta bez ponownego wdrożenia. Zachowujemy identyfikatory dotychczasowych tagów i ich przypisania do miejsc.

**Odbiór:** zapisujemy wyniki wersji wyjściowej i wybranych wariantów na tym samym zestawie zadań. Wprowadzamy usprawnienia uzasadnione pomiarem, ponawiamy pomiary i dokumentujemy decyzje. Sprawdzamy, czy zysk kosztu lub czasu zachowuje uzgodnioną jakość redakcyjną i zasady bezpieczeństwa.

## Kolejność i zależności

Zadania 1–5 realizujemy w kolejności listy. Zadanie 6 korzysta ze szkicu, edytora i podglądu; zadanie 7 rozszerza agenta o źródła. Zadanie 8 zależy od obsługi materiałów z zadania 3 i dokumentów z zadania 7. Zadanie 9 można realizować równolegle z pracami nad agentem. Zadanie 10 weryfikuje całość. Limity potrzebne do bezpiecznego uruchomienia agenta muszą powstać wraz z nim; zadanie 10 domyka ich prezentację i odbiór. Zadanie 11 następuje po odbiorze fazy 10 i wykorzystuje działającą wersję jako punkt odniesienia.
