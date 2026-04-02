"""Unit tests for paraflux.math module."""
import sys
sys.path.insert(0, '.')

import pytest
from paraflux import math
from paraflux.constants import WAD, NORM, BPS
from paraflux.errors import ParaFluxError

WAD_INT = 10**18


class TestScaleConversions:
    def test_wad_to_number(self):
        assert math.wad_to_number(WAD_INT) == 1.0
        assert math.wad_to_number(20 * WAD_INT) == 20.0
        assert abs(math.wad_to_number(WAD_INT // 2) - 0.5) < 1e-10

    def test_number_to_wad(self):
        assert math.number_to_wad(1.0) == WAD_INT
        assert math.number_to_wad(20.0) == 20 * WAD_INT

    def test_usdc_to_wad(self):
        assert math.usdc_to_wad(1_000_000) == WAD_INT
        assert math.usdc_to_wad(100_000_000) == 100 * WAD_INT

    def test_wad_to_usdc(self):
        assert math.wad_to_usdc(WAD_INT) == 1_000_000
        assert math.wad_to_usdc(100 * WAD_INT) == 100_000_000

    def test_number_to_usdc(self):
        assert math.number_to_usdc(100.0) == 100_000_000
        assert math.number_to_usdc(0.5) == 500_000

    def test_usdc_to_number(self):
        assert math.usdc_to_number(1_000_000) == 1.0
        assert math.usdc_to_number(100_000_000) == 100.0

    def test_round_trip(self):
        assert math.wad_to_usdc(math.usdc_to_wad(12_345_678)) == 12_345_678


class TestWadArithmetic:
    def test_mul_wad(self):
        assert math.mul_wad(2 * WAD_INT, 3 * WAD_INT) == 6 * WAD_INT
        assert math.mul_wad(WAD_INT // 2, 4 * WAD_INT) == 2 * WAD_INT

    def test_div_wad(self):
        assert math.div_wad(6 * WAD_INT, 3 * WAD_INT) == 2 * WAD_INT
        assert math.div_wad(WAD_INT, 2 * WAD_INT) == WAD_INT // 2

    def test_div_wad_zero(self):
        with pytest.raises(ZeroDivisionError):
            math.div_wad(WAD_INT, 0)


class TestIndexMath:
    def test_compute_index_20(self):
        """HYPE=$20 -> index = 20^2/100 = 4"""
        assert math.compute_index(20 * WAD_INT) == 4 * WAD_INT

    def test_compute_index_10(self):
        """HYPE=$10 -> index = 10^2/100 = 1"""
        assert math.compute_index(10 * WAD_INT) == WAD_INT

    def test_compute_index_30(self):
        """HYPE=$30 -> index = 30^2/100 = 9"""
        assert math.compute_index(30 * WAD_INT) == 9 * WAD_INT

    def test_compute_notional(self):
        assert math.compute_notional(WAD_INT, 4 * WAD_INT) == 4 * WAD_INT
        assert math.compute_notional(2 * WAD_INT, 4 * WAD_INT) == 8 * WAD_INT


class TestPnL:
    def test_long_profit(self):
        pnl = math.compute_pnl(WAD_INT, 4 * WAD_INT, 5 * WAD_INT, True)
        assert pnl == WAD_INT

    def test_long_loss(self):
        pnl = math.compute_pnl(WAD_INT, 4 * WAD_INT, 3 * WAD_INT, True)
        assert pnl == -WAD_INT

    def test_short_profit(self):
        pnl = math.compute_pnl(WAD_INT, 4 * WAD_INT, 3 * WAD_INT, False)
        assert pnl == WAD_INT

    def test_short_loss(self):
        pnl = math.compute_pnl(WAD_INT, 4 * WAD_INT, 5 * WAD_INT, False)
        assert pnl == -WAD_INT

    def test_zero_change(self):
        assert math.compute_pnl(WAD_INT, 4 * WAD_INT, 4 * WAD_INT, True) == 0
        assert math.compute_pnl(WAD_INT, 4 * WAD_INT, 4 * WAD_INT, False) == 0


class TestSizeFromLeverage:
    def test_basic(self):
        index = 4 * WAD_INT
        size = math.compute_size_from_leverage(500, 2, index)
        assert abs(math.wad_to_number(size) - 250) < 1

    def test_higher_leverage_more_size(self):
        index = 4 * WAD_INT
        size1 = math.compute_size_from_leverage(1000, 1, index)
        size3 = math.compute_size_from_leverage(1000, 3, index)
        assert size3 > size1
        assert abs(math.wad_to_number(size3) / math.wad_to_number(size1) - 3) < 0.01


class TestFeeEstimation:
    trading_fee = 7 * WAD_INT // 10000
    impact_coeff = 3 * WAD_INT // 10

    def test_base_fee(self):
        notional = 1000 * WAD_INT
        pool_tvl = 100000 * WAD_INT
        fee = math.estimate_fee(notional, pool_tvl, self.trading_fee, self.impact_coeff)
        assert fee.base_fee == math.mul_wad(notional, self.trading_fee)

    def test_impact_quadratic(self):
        pool_tvl = 100000 * WAD_INT
        small = math.estimate_fee(100 * WAD_INT, pool_tvl, self.trading_fee, self.impact_coeff)
        big = math.estimate_fee(10000 * WAD_INT, pool_tvl, self.trading_fee, self.impact_coeff)
        assert big.impact_fee > small.impact_fee * 100

    def test_total_fee(self):
        fee = math.estimate_fee(1000 * WAD_INT, 100000 * WAD_INT, self.trading_fee, self.impact_coeff)
        assert fee.total_fee == fee.base_fee + fee.impact_fee

    def test_effective_bps(self):
        fee = math.estimate_fee(1000 * WAD_INT, 100000 * WAD_INT, self.trading_fee, self.impact_coeff)
        assert fee.effective_bps > 7
        assert fee.effective_bps < 100

    def test_zero_pool_tvl(self):
        fee = math.estimate_fee(1000 * WAD_INT, 0, self.trading_fee, self.impact_coeff)
        assert fee.impact_fee == 0


class TestHealth:
    def test_healthy_position(self):
        health = math.compute_health(1000 * WAD_INT, 0, 0, 4000 * WAD_INT)
        # maintenance = 4000 * 1500 / 10000 = 600, health = 1000/600 = 1.667
        assert abs(health - 1.667) < 0.01

    def test_loss_reduces_health(self):
        health = math.compute_health(1000 * WAD_INT, -500 * WAD_INT, 0, 4000 * WAD_INT)
        # equity = 500, maintenance = 600, health = 500/600 = 0.833
        assert abs(health - 0.833) < 0.01

    def test_funding_reduces_health(self):
        h1 = math.compute_health(1000 * WAD_INT, 0, 0, 4000 * WAD_INT)
        h2 = math.compute_health(1000 * WAD_INT, 0, 200 * WAD_INT, 4000 * WAD_INT)
        assert h2 < h1


class TestErrors:
    def test_error_has_code(self):
        err = ParaFluxError('test', 'TEST_CODE')
        assert err.code == 'TEST_CODE'
        assert str(err) == 'test'

    def test_parse_known_error(self):
        from paraflux.errors import parse_contract_error
        err = parse_contract_error(Exception('SlippageExceeded'))
        assert err.code == 'SLIPPAGE_EXCEEDED'

    def test_parse_unknown_error(self):
        from paraflux.errors import parse_contract_error
        err = parse_contract_error(Exception('SomethingWeird'))
        assert err.code == 'UNKNOWN'
