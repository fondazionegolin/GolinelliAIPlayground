import pytest

from app.services import weather_service as weather


@pytest.mark.parametrize("text, expected", [
    ("Che tempo fa domani a Bologna?", True),
    ("Marino, piove oggi?", True),
    ("mi servono le previsioni meteo per sabato", True),
    ("quanti gradi ci sono a Milano", True),
    ("prepara una lezione sul ciclo dell'acqua e la pioggia", False),
    ("le previsioni di vendita del progetto", False),
    ("ho tempo per una lezione domani?", False),
])
def test_is_weather_request(text, expected):
    assert weather.is_weather_request(text) is expected


@pytest.mark.parametrize("text, place", [
    ("Che tempo fa domani a Reggio Emilia?", "Reggio Emilia"),
    ("Marino, piove a Casalecchio di Reno stasera?", "Casalecchio di Reno"),
    ("meteo per Roma nel fine settimana", "Roma"),
    ("che tempo farà domani?", None),
    ("Ciao Marino, che tempo fa a Domenica?", None),
])
def test_place_in(text, place):
    assert weather.place_in(text) == place


def test_describe_lists_current_and_days():
    data = {
        "current": {"time": "2026-12-18T15:00", "temperature_2m": 8.8, "apparent_temperature": 6.1,
                    "relative_humidity_2m": 90, "precipitation": 0.4, "weather_code": 61, "wind_speed_10m": 9},
        "daily": {"time": ["2026-12-18", "2026-12-19", "2026-12-20"], "weather_code": [61, 3, 0],
                  "temperature_2m_max": [9, 8, 7], "temperature_2m_min": [4, 3, 1],
                  "precipitation_probability_max": [80, 20, 0], "precipitation_sum": [3, 0, 0],
                  "wind_speed_10m_max": [15, 10, 5]},
    }
    block = weather._describe(weather.Place("Bologna", "Emilia-Romagna", 44.49, 11.34), data, assumed=False)
    assert "Bologna (Emilia-Romagna)" in block and "pioggia debole" in block
    assert "- oggi 2026-12-18" in block and "- domani 2026-12-19" in block and "- domenica 2026-12-20" in block
    assert "Open-Meteo" in block


@pytest.mark.asyncio
async def test_forecast_block_skips_other_messages():
    assert await weather.forecast_block(None, None, "prepara un quiz sulle frazioni") is None
